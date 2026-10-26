import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { audienceStatusLabel, type MyQuestionDTO, type PublicQuestionDTO } from '@askbox/shared';
import { api, ApiError } from '../../lib/api';
import { useLivePublicSession, type PublicSessionSnapshot } from '../../lib/live';
import { dismiss, enqueue, onSent, useOutbox } from '../../lib/outbox';
import { useSocketConnected } from '../../lib/socket';
import { store, uuid } from '../../lib/storage';
import { timeAgo, useBrand, useDocumentTitle } from '../../lib/theme';
import {
  ConnectionBanner,
  ErrorBox,
  EventBadge,
  FullPageSpinner,
  Spinner,
  ThemeToggle,
} from '../../components/ui';

interface Props {
  queryKey: QueryKey;
  fetcher: () => Promise<PublicSessionSnapshot>;
  /** Shown above the form, e.g. a "switch session" link on the event page. */
  topSlot?: React.ReactNode;
}

export function AudienceSession({ queryKey, fetcher, topSlot }: Props) {
  const { data, error, refetch, isLoading } = useLivePublicSession(queryKey, fetcher);
  const connected = useSocketConnected();
  useBrand(data?.event.primaryColor);
  useDocumentTitle(data ? `Ask · ${data.session.title}` : undefined);

  if (isLoading) return <FullPageSpinner />;
  if (error || !data) return <ErrorBox error={error} onRetry={() => void refetch()} />;
  const { event, session, questions } = data;

  return (
    <div className="min-h-dvh pb-16">
      <ConnectionBanner connected={connected} />
      <header className="bg-brand text-brand-contrast">
        <div className="mx-auto flex max-w-xl items-center gap-3 px-4 pt-4 pb-5">
          <EventBadge event={event} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold tracking-wide uppercase opacity-80">
              {event.name}
            </p>
            <h1 className="text-lg leading-tight font-bold">{session.title}</h1>
            {session.speakers && <p className="truncate text-sm opacity-85">{session.speakers}</p>}
          </div>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-5 px-4 pt-4">
        {topSlot}
        <AskForm
          sessionId={session.id}
          open={session.status === 'open'}
          maxLength={session.maxQuestionLength}
          allowName={session.allowOptionalName}
          moderated={session.moderationEnabled}
        />
        <MyQuestions sessionId={session.id} publicQuestions={questions} />
        {session.upvotesEnabled && (
          <Feed sessionId={session.id} queryKey={queryKey} questions={questions} />
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

function AskForm({
  sessionId,
  open,
  maxLength,
  allowName,
  moderated,
}: {
  sessionId: string;
  open: boolean;
  maxLength: number;
  allowName: boolean;
  moderated: boolean;
}) {
  const draftKey = `askbox.draft.${sessionId}`;
  const [body, setBody] = useState(() => store.get(draftKey, ''));
  const [name, setName] = useState(() => store.get('askbox.name', ''));
  const [website, setWebsite] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const qc = useQueryClient();

  useEffect(() => store.set(draftKey, body), [draftKey, body]);

  useEffect(
    () =>
      onSent((q, item) => {
        if (item.sessionId !== sessionId) return;
        void qc.invalidateQueries({ queryKey: ['mine', sessionId] });
        setToast(
          q.status === 'approved'
            ? 'Sent ✓ — your question is live'
            : "Sent ✓ — it'll appear once approved",
        );
      }),
    [qc, sessionId],
  );
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const trimmed = body.trim();
  const tooShort = trimmed.length < 3;
  const left = maxLength - body.length;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (tooShort || left < 0 || !open) return;
    if (allowName) store.set('askbox.name', name);
    enqueue({
      clientRef: uuid(),
      sessionId,
      body: trimmed,
      displayName: allowName && name.trim() ? name.trim() : null,
      website: website || undefined,
    });
    setBody('');
    setToast('Sending…');
  }

  if (!open) {
    return (
      <div className="card p-5 text-center">
        <p className="font-semibold">Questions are closed for this session.</p>
        <p className="mt-1 text-sm text-stone-500">You can still follow the questions below.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-4" noValidate>
      <label htmlFor="q" className="block text-base font-semibold">
        Ask a question
      </label>
      <textarea
        id="q"
        className="input min-h-32 resize-y text-[17px] leading-snug"
        placeholder="Type your question. Nobody will know it's you."
        value={body}
        maxLength={maxLength + 50}
        onChange={(e) => setBody(e.target.value)}
        enterKeyHint="send"
      />
      <div className="flex items-center justify-between text-xs">
        <span className="text-stone-500">
          {moderated ? 'A moderator reviews questions first.' : 'Questions go live right away.'}
        </span>
        <span
          className={
            left < 0 ? 'font-bold text-red-600' : left < 30 ? 'text-amber-600' : 'text-stone-500'
          }
          aria-live="polite"
        >
          {body.length}/{maxLength}
        </span>
      </div>
      {allowName && (
        <div>
          <label className="label" htmlFor="name">
            Name{' '}
            <span className="font-normal text-stone-500">
              (optional — leave blank to stay anonymous)
            </span>
          </label>
          <input
            id="name"
            className="input"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
          />
        </div>
      )}
      {/* Honeypot for bots: hidden from people and screen readers. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Website
          <input
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>
      <button
        type="submit"
        className="btn-primary h-12 w-full text-base"
        disabled={tooShort || left < 0}
      >
        Send question
      </button>
      {toast && (
        <p
          className="rounded-xl bg-emerald-50 px-3 py-2 text-center text-sm font-semibold text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
          role="status"
        >
          {toast}
        </p>
      )}
      <p className="flex items-start gap-2 text-xs text-stone-500">
        <span aria-hidden>🔒</span>
        <span>
          Anonymous by design. We don't collect your name, number or IP address with your question
          {allowName ? ' (unless you type a name above)' : ''}.
        </span>
      </p>
    </form>
  );
}

// ---------------------------------------------------------------------------------------

function useMine(sessionId: string) {
  return useQuery({
    queryKey: ['mine', sessionId],
    queryFn: () =>
      api<{ questions: MyQuestionDTO[]; upvotedIds: string[] }>(
        `/api/public/sessions/${sessionId}/mine`,
        {
          auth: 'device',
        },
      ),
    // Rejections never reach the public room, so poll while anything is still pending.
    refetchInterval: (q) =>
      q.state.data?.questions.some((x) => x.status === 'pending') ? 15_000 : 60_000,
  });
}

function MyQuestions({
  sessionId,
  publicQuestions,
}: {
  sessionId: string;
  publicQuestions: PublicQuestionDTO[];
}) {
  const outbox = useOutbox(sessionId);
  const mine = useMine(sessionId);

  const live = useMemo(
    () => new Map(publicQuestions.map((q) => [q.id, q.status])),
    [publicQuestions],
  );
  const list = mine.data?.questions ?? [];
  if (!outbox.length && !list.length) return null;

  return (
    <section aria-labelledby="mine-h">
      <h2 id="mine-h" className="mb-2 text-sm font-bold tracking-wide text-stone-500 uppercase">
        Your questions
      </h2>
      <ul className="space-y-2">
        {outbox.map((item) => (
          <li key={item.clientRef} className="card p-3">
            <p className="text-[15px] break-words whitespace-pre-wrap">{item.body}</p>
            {item.error ? (
              <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-red-600">Not sent: {item.error}</span>
                <span className="flex gap-1">
                  <button
                    className="btn-ghost min-h-9 px-3 text-xs"
                    onClick={() => void navigator.clipboard?.writeText(item.body)}
                  >
                    Copy
                  </button>
                  <button
                    className="btn-ghost min-h-9 px-3 text-xs"
                    onClick={() => dismiss(item.clientRef)}
                  >
                    Remove
                  </button>
                </span>
              </div>
            ) : (
              <p className="mt-2 flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-400">
                <Spinner className="h-3.5 w-3.5" /> Sending…{' '}
                {item.attempts > 0 && '(waiting for connection)'}
              </p>
            )}
          </li>
        ))}
        {[...list].reverse().map((q) => {
          const status = live.get(q.id) ?? q.status;
          return (
            <li key={q.id} className="card p-3">
              <p className="text-[15px] break-words whitespace-pre-wrap">{q.body}</p>
              <p className="mt-2 text-xs text-stone-500">
                <span
                  className={
                    status === 'answering'
                      ? 'text-brand font-bold'
                      : status === 'rejected'
                        ? ''
                        : 'font-semibold text-stone-700 dark:text-stone-300'
                  }
                >
                  {audienceStatusLabel(status)}
                </span>{' '}
                · {timeAgo(q.createdAt)}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------------------

function Feed({
  sessionId,
  queryKey,
  questions,
}: {
  sessionId: string;
  queryKey: QueryKey;
  questions: PublicQuestionDTO[];
}) {
  const [sort, setSort] = useState<'top' | 'new'>(() => store.get('askbox.sort', 'top'));
  const qc = useQueryClient();
  const mine = useMine(sessionId);
  // Local overrides on top of what the server says this device has upvoted.
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const serverVoted = useMemo(() => new Set(mine.data?.upvotedIds ?? []), [mine.data]);
  const isVotedFn = (id: string) => overrides.get(id) ?? serverVoted.has(id);
  const setVoted = (id: string, v: boolean) => setOverrides((m) => new Map(m).set(id, v));

  const vote = useMutation({
    mutationFn: (v: { id: string; upvoted: boolean }) =>
      api<{ upvoted: boolean; upvoteCount: number }>(`/api/public/questions/${v.id}/upvote`, {
        auth: 'device',
        body: { upvoted: v.upvoted },
      }),
    onMutate: (v) => {
      setVoted(v.id, v.upvoted);
      patchCount(v.id, v.upvoted ? 1 : -1);
    },
    onSuccess: (r, v) => setCount(v.id, r.upvoteCount),
    onError: (err, v) => {
      setVoted(v.id, !v.upvoted);
      patchCount(v.id, v.upvoted ? -1 : 1);
      if (err instanceof ApiError && err.status === 429)
        alert('Slow down a little — too many votes.');
    },
  });

  function patchCount(id: string, delta: number) {
    qc.setQueryData<PublicSessionSnapshot>(queryKey, (old) =>
      old
        ? {
            ...old,
            questions: old.questions.map((q) =>
              q.id === id ? { ...q, upvoteCount: Math.max(0, q.upvoteCount + delta) } : q,
            ),
          }
        : old,
    );
  }
  function setCount(id: string, count: number) {
    qc.setQueryData<PublicSessionSnapshot>(queryKey, (old) =>
      old
        ? {
            ...old,
            questions: old.questions.map((q) => (q.id === id ? { ...q, upvoteCount: count } : q)),
          }
        : old,
    );
  }

  const now = questions.find((q) => q.status === 'answering');
  const queue = questions
    .filter((q) => q.status === 'approved')
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sort === 'top' && a.upvoteCount !== b.upvoteCount) return b.upvoteCount - a.upvoteCount;
      return b.createdAt.localeCompare(a.createdAt);
    });
  const answered = questions
    .filter((q) => q.status === 'answered')
    .sort((a, b) => (b.answeredAt ?? '').localeCompare(a.answeredAt ?? ''));

  const item = (q: PublicQuestionDTO) => {
    const isVoted = isVotedFn(q.id);
    const disabled = q.status === 'answered';
    return (
      <li
        key={q.id}
        className={`card flex gap-3 p-3 ${q.status === 'answering' ? 'ring-brand ring-2' : ''}`}
      >
        <div className="min-w-0 flex-1">
          {q.pinned && <span className="pill bg-brand/10 text-brand mb-1">📌 Pinned</span>}
          <p className="text-[15px] break-words whitespace-pre-wrap">{q.body}</p>
          <p className="mt-1 text-xs text-stone-500">
            {q.displayName} · {timeAgo(q.createdAt)}
          </p>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => vote.mutate({ id: q.id, upvoted: !isVoted })}
          aria-pressed={isVoted}
          aria-label={`${isVoted ? 'Remove upvote' : 'Upvote'} (${q.upvoteCount})`}
          className={`flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl border text-sm font-bold transition ${
            isVoted
              ? 'border-brand bg-brand text-brand-contrast'
              : 'border-stone-300 dark:border-stone-700'
          } disabled:opacity-60`}
        >
          <span aria-hidden>▲</span>
          {q.upvoteCount}
        </button>
      </li>
    );
  };

  return (
    <section aria-labelledby="feed-h" className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="feed-h" className="text-sm font-bold tracking-wide text-stone-500 uppercase">
          Questions ({queue.length + (now ? 1 : 0)})
        </h2>
        <div
          className="flex rounded-xl bg-stone-200/70 p-1 text-sm dark:bg-stone-800"
          role="tablist"
        >
          {(['top', 'new'] as const).map((s) => (
            <button
              key={s}
              role="tab"
              aria-selected={sort === s}
              onClick={() => {
                setSort(s);
                store.set('askbox.sort', s);
              }}
              className={`min-h-9 rounded-lg px-3 font-semibold ${sort === s ? 'bg-white shadow-sm dark:bg-stone-950' : 'text-stone-500'}`}
            >
              {s === 'top' ? 'Top' : 'Newest'}
            </button>
          ))}
        </div>
      </div>
      {now && (
        <div>
          <p className="text-brand mb-1 text-xs font-bold tracking-wide uppercase">Now answering</p>
          <ul>{item(now)}</ul>
        </div>
      )}
      {queue.length ? (
        <ul className="space-y-2">{queue.map(item)}</ul>
      ) : (
        !now && (
          <p className="card p-5 text-center text-sm text-stone-500">
            No questions yet. Be the first to ask!
          </p>
        )
      )}
      {answered.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer py-2 text-sm font-semibold text-stone-500">
            Answered ({answered.length})
          </summary>
          <ul className="space-y-2 opacity-75">{answered.map(item)}</ul>
        </details>
      )}
    </section>
  );
}
