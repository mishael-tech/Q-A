import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import {
  compareQueue,
  rooms,
  WS,
  type EventDTO,
  type QuestionStatus,
  type SessionDTO,
  type StaffQuestionDTO,
} from '@askbox/shared';
import { staffApi } from '../../lib/api';
import { upsertById } from '../../lib/live';
import { usePollingFallback, useRoom, useSocketConnected } from '../../lib/socket';
import { store } from '../../lib/storage';
import { timeAgo, useBrand, useDocumentTitle } from '../../lib/theme';
import {
  ConnectionBanner,
  ErrorBox,
  FullPageSpinner,
  Modal,
  StatusPill,
  ThemeToggle,
  Toggle,
} from '../../components/ui';

interface Snapshot {
  event: EventDTO;
  session: SessionDTO;
  readerLinkActive: boolean;
  questions: StaffQuestionDTO[];
}

type Col = 'pending' | 'approved' | 'answered' | 'rejected';
const COLS: { id: Col; label: string; key: string }[] = [
  { id: 'pending', label: 'Pending', key: '1' },
  { id: 'approved', label: 'Approved', key: '2' },
  { id: 'answered', label: 'Answered', key: '3' },
  { id: 'rejected', label: 'Rejected', key: '4' },
];

function useBeep() {
  const ctxRef = useRef<AudioContext | null>(null);
  useEffect(() => {
    // Browsers only allow audio after a user gesture; unlock on the first click/key.
    const unlock = () => {
      ctxRef.current ??= new AudioContext();
      void ctxRef.current.resume();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
  return useCallback(() => {
    const ctx = ctxRef.current;
    if (!ctx || ctx.state !== 'running') return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.3);
  }, []);
}

export default function Moderator({ sessionId }: { sessionId: string }) {
  const qc = useQueryClient();
  const key = useMemo(() => ['staff-session', sessionId], [sessionId]);
  const refetchInterval = usePollingFallback();
  const connected = useSocketConnected();
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: key,
    queryFn: () => staffApi<Snapshot>(`/api/staff/sessions/${sessionId}`),
    refetchInterval,
  });
  useBrand(data?.event.primaryColor);

  const [tab, setTab] = useState<Col>('pending');
  const [selected, setSelected] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<StaffQuestionDTO | null>(null);
  const [merging, setMerging] = useState<StaffQuestionDTO | null>(null);
  const [readerUrl, setReaderUrl] = useState<string | null>(null);
  const [sound, setSound] = useState(() => store.get('askbox.mod.sound', true));
  const [flash, setFlash] = useState(0);
  const beep = useBeep();
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const update = (fn: (s: Snapshot) => Snapshot) =>
    qc.setQueryData<Snapshot>(key, (old) => (old ? fn(old) : old));
  const applyQuestion = (q: StaffQuestionDTO) =>
    update((s) => ({
      ...s,
      questions: q.mergedIntoId
        ? s.questions.filter((x) => x.id !== q.id)
        : upsertById(s.questions, q),
    }));

  useRoom(
    rooms.sessionStaff(sessionId),
    {
      [WS.questionUpsert]: (q: StaffQuestionDTO) => {
        const prev = qc.getQueryData<Snapshot>(key);
        const isNew = !prev?.questions.some((x) => x.id === q.id);
        applyQuestion(q);
        if (isNew && q.status === 'pending') {
          setFlash((n) => n + 1);
          if (soundRef.current) beep();
        }
      },
      [WS.questionVotes]: (p: { id: string; upvoteCount: number }) =>
        update((s) => ({
          ...s,
          questions: s.questions.map((x) =>
            x.id === p.id ? { ...x, upvoteCount: p.upvoteCount } : x,
          ),
        })),
      [WS.sessionUpdate]: (sess: SessionDTO) =>
        update((s) => (sess.id === s.session.id ? { ...s, session: sess } : s)),
    },
    () => void refetch(),
  );

  const columns = useMemo(() => {
    const qs = data?.questions ?? [];
    const order = data?.session.queueOrder ?? 'upvotes';
    return {
      pending: qs
        .filter((q) => q.status === 'pending')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      approved: qs
        .filter((q) => q.status === 'approved' || q.status === 'answering')
        .sort(compareQueue(order)),
      answered: qs
        .filter((q) => q.status === 'answered')
        .sort((a, b) => (b.answeredAt ?? '').localeCompare(a.answeredAt ?? '')),
      rejected: qs
        .filter((q) => q.status === 'rejected')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    } satisfies Record<Col, StaffQuestionDTO[]>;
  }, [data]);

  useDocumentTitle(
    data
      ? `${columns.pending.length ? `(${columns.pending.length}) ` : ''}Moderate · ${data.session.title}`
      : undefined,
  );

  // ---------- mutations ----------
  const act = useMutation({
    mutationFn: async (
      a:
        | { kind: 'status'; id: string; status: QuestionStatus }
        | { kind: 'pin'; id: string; pinned: boolean }
        | { kind: 'edit'; id: string; editedBody: string | null }
        | { kind: 'merge'; id: string; targetId: string },
    ) => {
      switch (a.kind) {
        case 'status':
          return staffApi<StaffQuestionDTO>(`/api/staff/questions/${a.id}/status`, {
            body: { status: a.status },
          });
        case 'pin':
          return staffApi<StaffQuestionDTO>(`/api/staff/questions/${a.id}/pin`, {
            body: { pinned: a.pinned },
          });
        case 'edit':
          return staffApi<StaffQuestionDTO>(`/api/staff/questions/${a.id}`, {
            method: 'PATCH',
            body: { editedBody: a.editedBody },
          });
        case 'merge':
          return staffApi<StaffQuestionDTO>(`/api/staff/questions/${a.id}/merge`, {
            body: { targetId: a.targetId },
          });
      }
    },
    onSuccess: (q, a) => {
      if (a.kind === 'merge')
        update((s) => ({ ...s, questions: s.questions.filter((x) => x.id !== a.id) }));
      applyQuestion(q);
    },
    onError: (err) => alert(err instanceof Error ? err.message : 'Action failed'),
  });

  const bulk = useMutation({
    mutationFn: (status: 'approved' | 'rejected') =>
      staffApi<{ updated: number; skipped: number }>(`/api/staff/sessions/${sessionId}/bulk`, {
        body: { ids: [...checked], status },
      }),
    onSuccess: () => {
      setChecked(new Set());
      void refetch();
    },
  });

  const patchSession = useMutation({
    mutationFn: (patch: Partial<SessionDTO>) =>
      staffApi<SessionDTO>(`/api/staff/sessions/${sessionId}`, { method: 'PATCH', body: patch }),
    onSuccess: (sess) => update((s) => ({ ...s, session: sess })),
    onError: (err) => alert(err instanceof Error ? err.message : 'Failed'),
  });
  const goLive = useMutation({
    mutationFn: () =>
      staffApi<SessionDTO>(`/api/staff/sessions/${sessionId}/go-live`, { method: 'POST' }),
    onSuccess: (sess) => update((s) => ({ ...s, session: sess })),
  });
  const readerLink = useMutation({
    mutationFn: (revoke: boolean) =>
      staffApi<{ url?: string }>(`/api/staff/sessions/${sessionId}/reader-link`, {
        method: revoke ? 'DELETE' : 'POST',
      }),
    onSuccess: (r, revoke) => {
      update((s) => ({ ...s, readerLinkActive: !revoke }));
      if (r.url) setReaderUrl(r.url);
    },
  });

  // ---------- keyboard ----------
  const list = columns[tab];
  const current = list.find((q) => q.id === selected) ?? null;

  const moveSelection = useCallback(
    (delta: number) => {
      if (!list.length) return;
      const i = list.findIndex((q) => q.id === selected);
      const next = list[Math.min(list.length - 1, Math.max(0, i === -1 ? 0 : i + delta))]!;
      setSelected(next.id);
      document.getElementById(`q-${next.id}`)?.scrollIntoView({ block: 'nearest' });
    },
    [list, selected],
  );

  const decide = useCallback(
    (q: StaffQuestionDTO, status: QuestionStatus) => {
      // Keep the cursor in place: select the next item before this one leaves the column.
      const i = list.findIndex((x) => x.id === q.id);
      const nextQ = list[i + 1] ?? list[i - 1];
      act.mutate({ kind: 'status', id: q.id, status });
      if (nextQ && status !== q.status) setSelected(nextQ.id);
    },
    [list, act],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.closest('input, textarea, select, dialog[open]'))
        return;
      const k = e.key.toLowerCase();
      const col = COLS.find((c) => c.key === k);
      if (col) return setTab(col.id);
      if (k === 'j') return moveSelection(1);
      if (k === 'k') return moveSelection(-1);
      if (!current) return;
      if (k === 'a' && current.status !== 'approved' && current.status !== 'answering')
        decide(current, 'approved');
      else if (k === 'r' && (current.status === 'pending' || current.status === 'approved'))
        decide(current, 'rejected');
      else if (k === 'e') {
        e.preventDefault();
        setEditing(current);
      } else if (k === 'p') act.mutate({ kind: 'pin', id: current.id, pinned: !current.pinned });
      else if (k === 'd' && (current.status === 'approved' || current.status === 'answering'))
        decide(current, 'answered');
      else if (k === 'm') setMerging(current);
      else if (k === 'x')
        setChecked((s) => {
          const n = new Set(s);
          if (n.has(current.id)) n.delete(current.id);
          else n.add(current.id);
          return n;
        });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, moveSelection, decide, act]);

  if (isLoading) return <FullPageSpinner />;
  if (error || !data) return <ErrorBox error={error} onRetry={() => void refetch()} />;
  const { session, event } = data;

  const card = (q: StaffQuestionDTO) => (
    <QuestionCard
      key={q.id}
      q={q}
      selected={selected === q.id}
      checked={checked.has(q.id)}
      onSelect={() => setSelected(q.id)}
      onCheck={(v) =>
        setChecked((s) => {
          const n = new Set(s);
          if (v) n.add(q.id);
          else n.delete(q.id);
          return n;
        })
      }
      onStatus={(st) => decide(q, st)}
      onPin={() => act.mutate({ kind: 'pin', id: q.id, pinned: !q.pinned })}
      onEdit={() => setEditing(q)}
      onMerge={() => setMerging(q)}
    />
  );

  return (
    <div className="min-h-dvh">
      <ConnectionBanner connected={connected} />
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/95 backdrop-blur dark:border-stone-800 dark:bg-stone-900/95">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-4 py-2">
          <Link href="/staff" className="btn-ghost min-h-9 px-3" aria-label="Back to sessions">
            ←
          </Link>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-stone-500">{event.name}</p>
            <h1 className="truncate font-bold">{session.title}</h1>
          </div>
          <StatusPill status={session.status} />
          {session.status === 'open' ? (
            <button
              className="btn-danger min-h-9 px-3"
              onClick={() => patchSession.mutate({ status: 'closed' })}
            >
              Close questions
            </button>
          ) : (
            <>
              <button
                className="btn-success min-h-9 px-3"
                onClick={() => patchSession.mutate({ status: 'open' })}
              >
                Open questions
              </button>
              <button
                className="btn-primary min-h-9 px-3"
                title="Open this session and close any other open session, so the event QR points here"
                onClick={() =>
                  confirm('Make this the live session? Other open sessions will close.') &&
                  goLive.mutate()
                }
              >
                Make live
              </button>
            </>
          )}
          <ThemeToggle />
        </div>
        <details className="mx-auto max-w-[1600px] px-4 pb-2">
          <summary className="cursor-pointer text-sm font-semibold text-stone-600 dark:text-stone-300">
            Session settings, reader link & shortcuts
          </summary>
          <div className="grid gap-x-8 gap-y-1 py-2 sm:grid-cols-2 lg:grid-cols-4">
            <Toggle
              label="Moderation"
              hint="Off = questions go live instantly (filtered ones are held)"
              checked={session.moderationEnabled}
              onChange={(v) => patchSession.mutate({ moderationEnabled: v })}
            />
            <Toggle
              label="Upvotes & public feed"
              checked={session.upvotesEnabled}
              onChange={(v) => patchSession.mutate({ upvotesEnabled: v })}
            />
            <Toggle
              label="Allow optional names"
              checked={session.allowOptionalName}
              onChange={(v) => patchSession.mutate({ allowOptionalName: v })}
            />
            <Toggle
              label="Sound on new questions"
              checked={sound}
              onChange={(v) => {
                setSound(v);
                store.set('askbox.mod.sound', v);
              }}
            />
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm font-medium">
              Reader queue order
              <select
                className="input w-auto py-1.5"
                value={session.queueOrder}
                onChange={(e) =>
                  patchSession.mutate({ queueOrder: e.target.value as SessionDTO['queueOrder'] })
                }
              >
                <option value="upvotes">Pinned, then most upvoted</option>
                <option value="time">Pinned, then oldest first</option>
              </select>
            </label>
            <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">Guest reader link:</span>
              <button className="btn-ghost min-h-9 px-3" onClick={() => readerLink.mutate(false)}>
                {data.readerLinkActive ? 'New link' : 'Create link'}
              </button>
              {data.readerLinkActive && (
                <button
                  className="btn-ghost min-h-9 px-3"
                  onClick={() => confirm('Revoke the reader link?') && readerLink.mutate(true)}
                >
                  Revoke
                </button>
              )}
            </div>
            <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
              <Link href={`/staff/sessions/${sessionId}/read`} className="btn-ghost min-h-9 px-3">
                Reader view
              </Link>
              <a
                href={`/${event.slug}/screen`}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost min-h-9 px-3"
              >
                Projector ↗
              </a>
              <a
                href={session.publicUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost min-h-9 px-3"
              >
                Audience ↗
              </a>
            </div>
            <p className="text-xs leading-relaxed text-stone-500">
              Keys: <kbd>J</kbd>/<kbd>K</kbd> move · <kbd>A</kbd> approve · <kbd>R</kbd> reject ·{' '}
              <kbd>E</kbd> edit · <kbd>P</kbd> pin · <kbd>D</kbd> done · <kbd>M</kbd> merge ·{' '}
              <kbd>X</kbd> select · <kbd>1</kbd>–<kbd>4</kbd> columns
            </p>
          </div>
        </details>
        {/* Tabs (small screens) */}
        <nav className="flex gap-1 overflow-x-auto px-4 pb-2 lg:hidden" role="tablist">
          {COLS.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={tab === c.id}
              onClick={() => setTab(c.id)}
              className={`rounded-lg px-3 py-2 text-sm font-semibold whitespace-nowrap ${tab === c.id ? 'bg-brand text-brand-contrast' : 'bg-stone-100 dark:bg-stone-800'}`}
            >
              {c.label} ({columns[c.id].length})
            </button>
          ))}
        </nav>
      </header>

      {checked.size > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center justify-center gap-2 border-t border-amber-300 bg-amber-50 px-4 py-3 text-sm shadow-lg dark:border-amber-800 dark:bg-amber-950">
          <strong>{checked.size} selected</strong>
          <button className="btn-success min-h-9 px-3" onClick={() => bulk.mutate('approved')}>
            Approve all
          </button>
          <button className="btn-danger min-h-9 px-3" onClick={() => bulk.mutate('rejected')}>
            Reject all
          </button>
          <button className="btn-ghost min-h-9 px-3" onClick={() => setChecked(new Set())}>
            Clear
          </button>
        </div>
      )}

      <main className="mx-auto grid max-w-[1600px] gap-4 p-4 pb-24 lg:grid-cols-4">
        {COLS.map((c) => (
          <section
            key={c.id}
            className={`${tab === c.id ? '' : 'hidden'} min-w-0 lg:block`}
            aria-label={c.label}
            onClick={() => setTab(c.id)}
          >
            <div
              key={c.id === 'pending' ? flash : undefined}
              className={`mb-2 flex items-center justify-between rounded-lg px-1 ${c.id === 'pending' && flash ? 'animate-flash' : ''}`}
            >
              <h2 className="text-sm font-bold tracking-wide text-stone-500 uppercase">
                {c.label} <span className="text-stone-400">({columns[c.id].length})</span>
              </h2>
              {c.id === 'pending' && columns.pending.length > 0 && (
                <button
                  className="text-xs font-semibold text-stone-500 hover:underline"
                  onClick={() => setChecked(new Set(columns.pending.map((q) => q.id)))}
                >
                  Select all
                </button>
              )}
            </div>
            <ul className="space-y-2">{columns[c.id].map(card)}</ul>
            {columns[c.id].length === 0 && (
              <p className="rounded-xl border border-dashed border-stone-300 p-4 text-center text-sm text-stone-400 dark:border-stone-700">
                Nothing here
              </p>
            )}
          </section>
        ))}
      </main>

      <EditModal
        q={editing}
        onClose={() => setEditing(null)}
        onSave={(text) => editing && act.mutate({ kind: 'edit', id: editing.id, editedBody: text })}
      />
      <MergeModal
        source={merging}
        candidates={(data.questions ?? []).filter(
          (q) => q.id !== merging?.id && q.status !== 'rejected',
        )}
        onClose={() => setMerging(null)}
        onMerge={(targetId) => merging && act.mutate({ kind: 'merge', id: merging.id, targetId })}
      />
      <Modal open={!!readerUrl} onClose={() => setReaderUrl(null)} title="Guest reader link">
        <p className="mb-3 text-sm text-stone-500">
          Send this to the speaker or reader. It only shows approved questions. Anyone with it can
          mark questions as answered, so share it privately. Creating a new link disables the old
          one.
        </p>
        <input
          className="input font-mono text-xs"
          readOnly
          value={readerUrl ?? ''}
          onFocus={(e) => e.target.select()}
        />
        <button
          className="btn-primary mt-3 w-full"
          onClick={() => void navigator.clipboard?.writeText(readerUrl ?? '')}
        >
          Copy link
        </button>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

const FLAG_LABEL: Record<string, string> = {
  profanity: 'Language',
  phone: 'Phone number',
  email: 'Email',
  link: 'Link',
  handle: 'Social handle',
};

function QuestionCard({
  q,
  selected,
  checked,
  onSelect,
  onCheck,
  onStatus,
  onPin,
  onEdit,
  onMerge,
}: {
  q: StaffQuestionDTO;
  selected: boolean;
  checked: boolean;
  onSelect: () => void;
  onCheck: (v: boolean) => void;
  onStatus: (s: QuestionStatus) => void;
  onPin: () => void;
  onEdit: () => void;
  onMerge: () => void;
}) {
  const b = 'btn-ghost min-h-9 px-2.5 text-xs';
  return (
    <li
      id={`q-${q.id}`}
      onClick={onSelect}
      className={`card p-3 ${selected ? 'ring-brand ring-2' : ''} ${q.status === 'answering' ? 'border-brand' : ''}`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 accent-[var(--brand)]"
          checked={checked}
          onChange={(e) => onCheck(e.target.checked)}
          aria-label="Select"
          onClick={(e) => e.stopPropagation()}
        />
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap gap-1">
            {q.status === 'answering' && <StatusPill status="answering" />}
            {q.pinned && <span className="pill bg-brand/10 text-brand">📌 Pinned</span>}
            {q.flags.map((f) => (
              <span
                key={f}
                className="pill bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300"
                title={q.flagMatches.join(', ')}
              >
                ⚠ {FLAG_LABEL[f] ?? f}
              </span>
            ))}
          </div>
          <p className="text-[15px] break-words whitespace-pre-wrap">{q.body}</p>
          {q.editedBody && (
            <p className="mt-1 border-l-2 border-stone-300 pl-2 text-xs break-words text-stone-500 dark:border-stone-700">
              <span className="font-semibold">Original:</span> {q.originalBody}
            </p>
          )}
          {q.flagMatches.length > 0 && (
            <p className="mt-1 text-xs text-red-700 dark:text-red-400">
              Matched: {q.flagMatches.join(', ')}
            </p>
          )}
          <p className="mt-1 text-xs text-stone-500">
            {q.displayName !== 'Anonymous' && (
              <span className="font-semibold">{q.displayName} · </span>
            )}
            {timeAgo(q.createdAt)} · ▲ {q.upvoteCount}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
        {q.status === 'pending' && (
          <>
            <button
              className="btn-success min-h-9 px-3 text-xs"
              onClick={() => onStatus('approved')}
            >
              Approve
            </button>
            <button
              className="btn-danger min-h-9 px-3 text-xs"
              onClick={() => onStatus('rejected')}
            >
              Reject
            </button>
          </>
        )}
        {q.status === 'approved' && (
          <>
            <button className={b} onClick={() => onStatus('answered')}>
              Mark answered
            </button>
            <button className={b} onClick={onPin}>
              {q.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button className={b} onClick={() => onStatus('rejected')}>
              Reject
            </button>
            <button className={b} onClick={() => onStatus('pending')}>
              Unapprove
            </button>
          </>
        )}
        {q.status === 'answering' && (
          <>
            <button
              className="btn-success min-h-9 px-3 text-xs"
              onClick={() => onStatus('answered')}
            >
              Done
            </button>
            <button className={b} onClick={() => onStatus('approved')}>
              Back to queue
            </button>
          </>
        )}
        {q.status === 'answered' && (
          <button className={b} onClick={() => onStatus('approved')}>
            Reopen
          </button>
        )}
        {q.status === 'rejected' && (
          <>
            <button className={b} onClick={() => onStatus('approved')}>
              Approve
            </button>
            <button className={b} onClick={() => onStatus('pending')}>
              Back to pending
            </button>
          </>
        )}
        {q.status !== 'rejected' && (
          <button className={b} onClick={onEdit}>
            Edit
          </button>
        )}
        {q.status !== 'answering' && q.status !== 'rejected' && (
          <button className={b} onClick={onMerge}>
            Merge…
          </button>
        )}
      </div>
    </li>
  );
}

function EditModal({
  q,
  onClose,
  onSave,
}: {
  q: StaffQuestionDTO | null;
  onClose: () => void;
  onSave: (text: string | null) => void;
}) {
  const [text, setText] = useState('');
  useEffect(() => setText(q?.body ?? ''), [q]);
  return (
    <Modal open={!!q} onClose={onClose} title="Edit question">
      <p className="mb-2 text-sm text-stone-500">
        Fix typos or remove identifying details. The audience sees your edit; staff still see the
        original.
      </p>
      <textarea
        className="input min-h-36"
        value={text}
        onChange={(e) => setText(e.target.value)}
        autoFocus
      />
      {q?.editedBody && <p className="mt-2 text-xs text-stone-500">Original: {q.originalBody}</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {q?.editedBody && (
          <button
            className="btn-ghost"
            onClick={() => {
              onSave(null);
              onClose();
            }}
          >
            Revert to original
          </button>
        )}
        <button
          className="btn-primary"
          disabled={!text.trim()}
          onClick={() => {
            onSave(text.trim());
            onClose();
          }}
        >
          Save edit
        </button>
      </div>
    </Modal>
  );
}

function MergeModal({
  source,
  candidates,
  onClose,
  onMerge,
}: {
  source: StaffQuestionDTO | null;
  candidates: StaffQuestionDTO[];
  onClose: () => void;
  onMerge: (targetId: string) => void;
}) {
  const [filter, setFilter] = useState('');
  useEffect(() => setFilter(''), [source]);
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const list = candidates
    .filter((c) => words.every((w) => c.body.toLowerCase().includes(w)))
    .sort(
      (a, b) =>
        Number(b.status === 'approved') - Number(a.status === 'approved') ||
        b.upvoteCount - a.upvoteCount,
    )
    .slice(0, 50);
  return (
    <Modal open={!!source} onClose={onClose} title="Merge duplicate" wide>
      <p className="mb-2 text-sm">
        <span className="text-stone-500">Merge</span> “{source?.body}”{' '}
        <span className="text-stone-500">
          into the question below. Upvotes are combined and this one disappears.
        </span>
      </p>
      <input
        className="input mb-3"
        placeholder="Search questions…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        autoFocus
      />
      <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
        {list.map((c) => (
          <li key={c.id}>
            <button
              className="card w-full p-3 text-left hover:border-brand"
              onClick={() => {
                onMerge(c.id);
                onClose();
              }}
            >
              <span className="mb-1 flex gap-2">
                <StatusPill status={c.status} />{' '}
                <span className="text-xs text-stone-500">▲ {c.upvoteCount}</span>
              </span>
              <span className="block text-sm">{c.body}</span>
            </button>
          </li>
        ))}
        {!list.length && <li className="text-sm text-stone-500">No matching questions.</li>}
      </ul>
    </Modal>
  );
}
