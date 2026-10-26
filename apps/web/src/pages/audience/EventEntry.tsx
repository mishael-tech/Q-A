import { useState } from 'react';
import { Link } from 'wouter';
import type { SessionDTO } from '@askbox/shared';
import { api } from '../../lib/api';
import { useLiveEvent, type PublicSessionSnapshot } from '../../lib/live';
import { formatTime, useBrand, useDocumentTitle } from '../../lib/theme';
import { ErrorBox, EventBadge, FullPageSpinner, ThemeToggle } from '../../components/ui';
import { AudienceSession } from './AudienceSession';

/**
 * `/{eventSlug}` — the one QR for the whole night. Shows whichever session is open,
 * a picker if several are, or the schedule if none are.
 */
export default function EventEntry({ slug }: { slug: string }) {
  const { data, error, isLoading, refetch } = useLiveEvent(slug);
  const [picked, setPicked] = useState<string | null>(null);
  useBrand(data?.event.primaryColor);
  useDocumentTitle(data?.event.name);

  if (isLoading) return <FullPageSpinner />;
  if (error || !data) return <ErrorBox error={error} onRetry={() => void refetch()} />;

  const open = data.sessions.filter((s) => s.status === 'open');
  const current = open.length === 1 ? open[0] : open.find((s) => s.id === picked);

  if (current) {
    return (
      <AudienceSession
        key={current.id}
        queryKey={['public-session', current.id]}
        fetcher={() => api<PublicSessionSnapshot>(`/api/public/sessions/${current.id}`)}
        topSlot={
          open.length > 1 ? (
            <button className="text-brand text-sm font-semibold" onClick={() => setPicked(null)}>
              ← Choose another session
            </button>
          ) : undefined
        }
      />
    );
  }

  return (
    <div className="min-h-dvh">
      <header className="bg-brand text-brand-contrast">
        <div className="mx-auto flex max-w-xl items-center gap-3 px-4 py-5">
          <EventBadge event={data.event} />
          <div className="min-w-0 flex-1">
            <h1 className="text-xl leading-tight font-bold">{data.event.name}</h1>
            <p className="text-sm opacity-85">
              {[data.event.venue, data.event.date].filter(Boolean).join(' · ')}
            </p>
          </div>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4 py-5">
        {open.length > 1 ? (
          <>
            <h2 className="text-lg font-bold">Which session are you in?</h2>
            <ul className="space-y-2">
              {open.map((s) => (
                <li key={s.id}>
                  <button
                    className="card w-full p-4 text-left hover:border-brand"
                    onClick={() => setPicked(s.id)}
                  >
                    <span className="block font-semibold">{s.title}</span>
                    {s.speakers && (
                      <span className="block text-sm text-stone-500">{s.speakers}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="card p-6 text-center">
            <p className="text-3xl" aria-hidden>
              🕰️
            </p>
            <p className="mt-2 text-lg font-bold">Questions open when the next session starts</p>
            <p className="mt-1 text-sm text-stone-500">
              Keep this page open. It switches over automatically.
            </p>
          </div>
        )}
        <Schedule sessions={data.sessions} eventSlug={slug} />
      </main>
    </div>
  );
}

function Schedule({ sessions, eventSlug }: { sessions: SessionDTO[]; eventSlug: string }) {
  if (!sessions.length) return null;
  return (
    <section>
      <h2 className="mb-2 text-sm font-bold tracking-wide text-stone-500 uppercase">
        Tonight's sessions
      </h2>
      <ol className="card divide-y divide-stone-200 dark:divide-stone-800">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center gap-3 p-3">
            <span className="w-16 shrink-0 text-sm font-semibold text-stone-500">
              {formatTime(s.startsAt)}
            </span>
            <span className="min-w-0 flex-1">
              <Link
                href={`/${eventSlug}/s/${s.slug}`}
                className="block font-medium hover:underline"
              >
                {s.title}
              </Link>
              {s.speakers && (
                <span className="block truncate text-xs text-stone-500">{s.speakers}</span>
              )}
            </span>
            <span className="text-xs font-semibold text-stone-500">
              {s.status === 'open' ? (
                <span className="text-emerald-600">Live</span>
              ) : s.status === 'closed' ? (
                'Ended'
              ) : (
                'Soon'
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
