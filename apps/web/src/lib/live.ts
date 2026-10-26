import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  rooms,
  WS,
  type EventDTO,
  type PublicEventSnapshot,
  type PublicQuestionDTO,
  type SessionDTO,
} from '@askbox/shared';
import { api } from './api';
import { usePollingFallback, useRoom } from './socket';

export interface PublicSessionSnapshot {
  event: EventDTO;
  session: SessionDTO;
  questions: PublicQuestionDTO[];
}

export function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

/**
 * A session's public questions, kept live over Socket.IO with a 10 s polling fallback.
 * Used by the audience page and the reader view.
 */
export function useLivePublicSession(
  key: QueryKey,
  fetcher: () => Promise<PublicSessionSnapshot>,
  enabled = true,
) {
  const qc = useQueryClient();
  const refetchInterval = usePollingFallback();
  const query = useQuery({ queryKey: key, queryFn: fetcher, refetchInterval, enabled });
  const sessionId = query.data?.session.id ?? null;

  const update = (fn: (old: PublicSessionSnapshot) => PublicSessionSnapshot) =>
    qc.setQueryData<PublicSessionSnapshot>(key, (old) => (old ? fn(old) : old));

  useRoom(
    sessionId ? rooms.sessionPublic(sessionId) : null,
    {
      [WS.questionUpsert]: (q: PublicQuestionDTO) =>
        update((old) => ({ ...old, questions: upsertById(old.questions, q) })),
      [WS.questionRemove]: (p: { id: string }) =>
        update((old) => ({ ...old, questions: old.questions.filter((x) => x.id !== p.id) })),
      [WS.questionVotes]: (p: { id: string; upvoteCount: number }) =>
        update((old) => ({
          ...old,
          questions: old.questions.map((x) =>
            x.id === p.id ? { ...x, upvoteCount: p.upvoteCount } : x,
          ),
        })),
      [WS.sessionUpdate]: (s: SessionDTO) =>
        update((old) => (s.id === old.session.id ? { ...old, session: s } : old)),
    },
    () => void query.refetch(),
  );
  return query;
}

/** Event + schedule, kept live so the event QR follows whichever session is open. */
export function useLiveEvent(slug: string) {
  const qc = useQueryClient();
  const key = ['event', slug];
  const refetchInterval = usePollingFallback(15_000);
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<PublicEventSnapshot>(`/api/public/events/${encodeURIComponent(slug)}`),
    refetchInterval,
  });
  const eventId = query.data?.event.id ?? null;
  useRoom(
    eventId ? rooms.eventPublic(eventId) : null,
    {
      [WS.sessionUpdate]: (s: SessionDTO) =>
        qc.setQueryData<PublicEventSnapshot>(key, (old) =>
          old
            ? {
                ...old,
                sessions: upsertById(old.sessions, s).sort((a, b) => a.position - b.position),
              }
            : old,
        ),
    },
    () => void query.refetch(),
  );
  return query;
}
