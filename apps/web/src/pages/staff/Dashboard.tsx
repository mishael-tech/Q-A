import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import type { EventDTO, SessionDTO } from '@askbox/shared';
import { staffApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatTime } from '../../lib/theme';
import { ErrorBox, Spinner, StatusPill } from '../../components/ui';

/** Staff landing: pick a session to moderate or read. */
export default function Dashboard() {
  const { user } = useAuth();
  const events = useQuery({
    queryKey: ['staff-events'],
    queryFn: () => staffApi<EventDTO[]>('/api/staff/events'),
  });

  if (events.isLoading) return <Spinner />;
  if (events.error) return <ErrorBox error={events.error} onRetry={() => void events.refetch()} />;
  const list = [...(events.data ?? [])].sort(
    (a, b) => Number(a.status === 'archived') - Number(b.status === 'archived'),
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Sessions</h1>
        <p className="text-sm text-stone-500">
          {user?.role === 'reader'
            ? 'Open the reader view for your session.'
            : 'Pick a session to moderate, or open the reader / projector views.'}
        </p>
      </div>
      {list.length === 0 && (
        <p className="card p-6 text-center text-stone-500">
          No events yet.{' '}
          {user?.role === 'admin' && (
            <Link href="/admin" className="text-brand font-semibold">
              Create one
            </Link>
          )}
        </p>
      )}
      {list.map((e) => (
        <EventCard key={e.id} event={e} role={user?.role ?? 'reader'} />
      ))}
    </div>
  );
}

function EventCard({ event, role }: { event: EventDTO; role: string }) {
  const q = useQuery({
    queryKey: ['staff-event', event.id],
    queryFn: () =>
      staffApi<{ event: EventDTO; sessions: SessionDTO[] }>(`/api/staff/events/${event.id}`),
  });
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 p-4 dark:border-stone-800">
        <span
          className="h-4 w-4 rounded-full"
          style={{ background: event.primaryColor }}
          aria-hidden
        />
        <h2 className="text-lg font-bold">{event.name}</h2>
        <StatusPill status={event.status} />
        <span className="text-sm text-stone-500">{event.date}</span>
        <span className="flex-1" />
        {role === 'admin' && (
          <Link href={`/admin/events/${event.id}`} className="btn-ghost min-h-9 px-3">
            Edit sessions
          </Link>
        )}
        <a
          href={`/${event.slug}/screen`}
          target="_blank"
          rel="noreferrer"
          className="btn-ghost min-h-9 px-3"
        >
          Projector ↗
        </a>
        <a
          href={`/${event.slug}`}
          target="_blank"
          rel="noreferrer"
          className="btn-ghost min-h-9 px-3"
        >
          Audience page ↗
        </a>
      </div>
      {q.isLoading ? (
        <div className="p-4">
          <Spinner />
        </div>
      ) : (
        <ul className="divide-y divide-stone-200 dark:divide-stone-800">
          {q.data?.sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 p-4">
              <span className="w-16 text-sm text-stone-500">{formatTime(s.startsAt)}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{s.title}</span>
                <span className="block text-xs text-stone-500">{s.speakers}</span>
              </span>
              <StatusPill status={s.status} />
              {role !== 'reader' && (
                <Link href={`/staff/sessions/${s.id}`} className="btn-primary min-h-9 px-3">
                  Moderate
                </Link>
              )}
              <Link href={`/staff/sessions/${s.id}/read`} className="btn-ghost min-h-9 px-3">
                Reader view
              </Link>
            </li>
          ))}
          {q.data?.sessions.length === 0 && (
            <li className="p-4 text-sm text-stone-500">No sessions in this event yet.</li>
          )}
        </ul>
      )}
    </section>
  );
}
