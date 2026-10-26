import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { compareQueue, type PublicQuestionDTO } from '@askbox/shared';
import { api, type RequestOptions } from '../../lib/api';
import { useLivePublicSession, type PublicSessionSnapshot } from '../../lib/live';
import { useSocketConnected } from '../../lib/socket';
import { store } from '../../lib/storage';
import { useBrand, useDocumentTitle, useTheme, useWakeLock } from '../../lib/theme';
import { ErrorBox, FullPageSpinner } from '../../components/ui';

type Auth = { kind: 'staff' } | { kind: 'link'; token: string };

function readerRequest<T>(auth: Auth, path: string, opts: RequestOptions = {}) {
  return auth.kind === 'staff'
    ? api<T>(path, { ...opts, auth: 'staff' })
    : api<T>(path, { ...opts, headers: { ...opts.headers, 'x-reader-token': auth.token } });
}

const TOKEN_KEY = 'askbox.reader-token';

/** `/read#<token>`: guest reader with a secret per-session link, no account needed. */
export default function GuestReader() {
  const [token] = useState(() => {
    const fromHash = window.location.hash.slice(1);
    if (fromHash) {
      try {
        sessionStorage.setItem(TOKEN_KEY, fromHash);
        // Hide the secret from the address bar (and from anyone looking over a shoulder).
        history.replaceState(null, '', '/read');
      } catch {
        /* ignore */
      }
      return fromHash;
    }
    try {
      return sessionStorage.getItem(TOKEN_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const auth = useMemo<Auth>(() => ({ kind: 'link', token }), [token]);
  const who = useQuery({
    queryKey: ['reader-whoami', token],
    queryFn: () => readerRequest<{ sessionId: string }>(auth, '/api/reader/whoami'),
    enabled: !!token,
    retry: 1,
  });
  if (!token)
    return (
      <ErrorBox
        error={new Error('This reader link is incomplete. Ask the moderator to send it again.')}
      />
    );
  if (who.isLoading) return <FullPageSpinner />;
  if (who.error || !who.data)
    return <ErrorBox error={who.error} onRetry={() => void who.refetch()} />;
  return <ReaderView sessionId={who.data.sessionId} auth={auth} />;
}

export function StaffReader({ sessionId }: { sessionId: string }) {
  const auth = useMemo<Auth>(() => ({ kind: 'staff' }), []);
  return <ReaderView sessionId={sessionId} auth={auth} />;
}

// ---------------------------------------------------------------------------------------

const SIZES = ['text-xl', 'text-2xl', 'text-3xl', 'text-4xl', 'text-5xl'];

function ReaderView({ sessionId, auth }: { sessionId: string; auth: Auth }) {
  const key = useMemo(() => ['reader', sessionId], [sessionId]);
  const { data, error, isLoading, refetch } = useLivePublicSession(key, () =>
    readerRequest<PublicSessionSnapshot>(auth, `/api/reader/sessions/${sessionId}`),
  );
  const connected = useSocketConnected();
  const [size, setSize] = useState(() => store.get('askbox.reader.size', 2));
  const [prompter, setPrompter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, toggleTheme] = useTheme();
  useWakeLock(true);
  useBrand(data?.event.primaryColor);
  useDocumentTitle(data ? `Reader · ${data.session.title}` : undefined);

  const { now, queue, answeredCount } = useMemo(() => {
    const qs = data?.questions ?? [];
    return {
      now: qs.find((q) => q.status === 'answering') ?? null,
      queue: qs
        .filter((q) => q.status === 'approved')
        .sort(compareQueue(data?.session.queueOrder ?? 'upvotes')),
      answeredCount: qs.filter((q) => q.status === 'answered').length,
    };
  }, [data]);

  async function act(q: PublicQuestionDTO, action: 'answering' | 'answered' | 'skip') {
    if (busy) return;
    setBusy(true);
    try {
      await readerRequest(auth, `/api/reader/sessions/${sessionId}/questions/${q.id}/${action}`, {
        method: 'POST',
      });
      await refetch();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  }

  const changeSize = (d: number) => {
    const n = Math.min(SIZES.length - 1, Math.max(0, size + d));
    setSize(n);
    store.set('askbox.reader.size', n);
  };

  if (isLoading) return <FullPageSpinner />;
  if (error || !data) return <ErrorBox error={error} onRetry={() => void refetch()} />;
  const textSize = SIZES[size]!;

  if (prompter) {
    return (
      <Teleprompter
        now={now}
        queue={queue}
        textSize={textSize}
        busy={busy}
        onAct={act}
        onExit={() => setPrompter(false)}
      />
    );
  }

  return (
    <div className="min-h-dvh bg-white text-black dark:bg-black dark:text-white">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b-2 border-stone-200 bg-white/95 px-4 py-2 dark:border-stone-800 dark:bg-black/95">
        <span
          className={`h-3 w-3 rounded-full ${connected ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'}`}
          title={connected ? 'Live' : 'Reconnecting'}
        />
        <h1 className="min-w-0 flex-1 truncate text-lg font-bold">{data.session.title}</h1>
        <button
          className="btn-ghost min-h-11 px-3 text-lg"
          onClick={() => changeSize(-1)}
          aria-label="Smaller text"
        >
          A−
        </button>
        <button
          className="btn-ghost min-h-11 px-3 text-lg"
          onClick={() => changeSize(1)}
          aria-label="Bigger text"
        >
          A+
        </button>
        <button className="btn-ghost min-h-11 px-3" onClick={toggleTheme} aria-label="Toggle theme">
          ◐
        </button>
        <button className="btn-primary min-h-11 px-4" onClick={() => setPrompter(true)}>
          Teleprompter
        </button>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 p-4">
        {now ? (
          <section className="border-brand rounded-3xl border-4 p-5" aria-live="polite">
            <p className="text-brand mb-2 text-sm font-black tracking-widest uppercase">
              Now answering
            </p>
            <p className={`${textSize} leading-snug font-bold break-words`}>{now.body}</p>
            <p className="mt-2 text-base text-stone-500">{now.displayName}</p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                className="btn-success h-16 text-xl"
                disabled={busy}
                onClick={() => void act(now, 'answered')}
              >
                ✓ Done
              </button>
              <button
                className="btn-ghost h-16 text-xl"
                disabled={busy}
                onClick={() => void act(now, 'skip')}
              >
                Skip
              </button>
            </div>
          </section>
        ) : (
          <p className="rounded-3xl border-4 border-dashed border-stone-300 p-6 text-center text-xl text-stone-500 dark:border-stone-700">
            {queue.length ? 'Pick the next question below.' : 'No approved questions yet.'}
          </p>
        )}

        <section>
          <h2 className="mb-3 text-sm font-black tracking-widest text-stone-500 uppercase">
            Up next ({queue.length}) · answered {answeredCount}
          </h2>
          <ol className="space-y-4">
            {queue.map((q, i) => (
              <li
                key={q.id}
                className="rounded-2xl border-2 border-stone-200 p-4 dark:border-stone-800"
              >
                <div className="mb-1 flex flex-wrap gap-2 text-sm font-bold text-stone-500">
                  <span>#{i + 1}</span>
                  {q.pinned && <span className="text-brand">📌 Pinned</span>}
                  <span>▲ {q.upvoteCount}</span>
                  {q.skippedAt && <span>Skipped earlier</span>}
                </div>
                <p className={`${textSize} leading-snug font-semibold break-words`}>{q.body}</p>
                <div className="mt-3 flex gap-3">
                  <button
                    className="btn-primary h-14 flex-1 text-lg"
                    disabled={busy}
                    onClick={() => void act(q, 'answering')}
                  >
                    Read this next
                  </button>
                  <button
                    className="btn-ghost h-14 px-5 text-lg"
                    disabled={busy}
                    onClick={() => void act(q, 'skip')}
                  >
                    Skip
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  );
}

function Teleprompter({
  now,
  queue,
  textSize,
  busy,
  onAct,
  onExit,
}: {
  now: PublicQuestionDTO | null;
  queue: PublicQuestionDTO[];
  textSize: string;
  busy: boolean;
  onAct: (q: PublicQuestionDTO, a: 'answering' | 'answered' | 'skip') => Promise<void>;
  onExit: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const safeIdx = Math.min(idx, Math.max(0, queue.length - 1));
  const q = now ?? queue[safeIdx] ?? null;

  useEffect(() => {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    return () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onExit();
      if (now) return;
      if (e.key === 'ArrowRight') setIdx((i) => Math.min(queue.length - 1, i + 1));
      if (e.key === 'ArrowLeft') setIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [now, queue.length, onExit]);

  return (
    <div
      className="fixed inset-0 flex flex-col bg-black text-white select-none"
      onTouchStart={(e) => (touch.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY })}
      onTouchEnd={(e) => {
        const start = touch.current;
        touch.current = null;
        if (!start || now) return;
        const dx = e.changedTouches[0]!.clientX - start.x;
        const dy = e.changedTouches[0]!.clientY - start.y;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
          setIdx((i) => (dx < 0 ? Math.min(queue.length - 1, i + 1) : Math.max(0, i - 1)));
        }
      }}
    >
      <div className="flex items-center justify-between p-3 text-sm text-stone-400">
        <span>
          {now
            ? 'NOW ANSWERING'
            : queue.length
              ? `Up next ${safeIdx + 1} / ${queue.length} · swipe to browse`
              : ''}
        </span>
        <button
          className="rounded-lg border border-stone-700 px-4 py-2 text-white"
          onClick={onExit}
        >
          Exit
        </button>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-y-auto px-6">
        {q ? (
          <p
            key={q.id}
            className={`animate-fade-up max-w-5xl text-center ${textSize} leading-tight font-bold break-words md:text-6xl`}
          >
            {q.body}
          </p>
        ) : (
          <p className="text-3xl text-stone-500">No approved questions yet.</p>
        )}
      </div>
      {q && (
        <div className="grid grid-cols-2 gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {now ? (
            <button
              className="h-20 rounded-2xl bg-emerald-600 text-2xl font-bold disabled:opacity-50"
              disabled={busy}
              onClick={() => void onAct(now, 'answered')}
            >
              ✓ Done
            </button>
          ) : (
            <button
              className="bg-brand text-brand-contrast h-20 rounded-2xl text-2xl font-bold disabled:opacity-50"
              disabled={busy}
              onClick={() => void onAct(q, 'answering')}
            >
              Read this next
            </button>
          )}
          <button
            className="h-20 rounded-2xl bg-stone-800 text-2xl font-bold disabled:opacity-50"
            disabled={busy}
            onClick={() => void onAct(q, 'skip')}
          >
            Skip
          </button>
        </div>
      )}
    </div>
  );
}
