import {
  PUBLIC_STATUSES,
  type EventDTO,
  type FilterFlag,
  type MyQuestionDTO,
  type PublicQuestionDTO,
  type SessionDTO,
  type StaffQuestionDTO,
  type StaffUserDTO,
} from '@askbox/shared';
import type { EventRow, QuestionRow, SessionRow, StaffUserRow } from '../db/schema';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function eventDTO(e: EventRow, baseUrl: string): EventDTO {
  return {
    id: e.id,
    name: e.name,
    slug: e.slug,
    date: e.date,
    venue: e.venue,
    primaryColor: e.primaryColor,
    hasLogo: !!e.logoDataUrl,
    status: e.status,
    publicUrl: `${baseUrl}/${e.slug}`,
  };
}

export function sessionDTO(s: SessionRow, eventSlug: string, baseUrl: string): SessionDTO {
  return {
    id: s.id,
    eventId: s.eventId,
    title: s.title,
    slug: s.slug,
    speakers: s.speakers,
    startsAt: iso(s.startsAt),
    position: s.position,
    status: s.status,
    moderationEnabled: s.moderationEnabled,
    upvotesEnabled: s.upvotesEnabled,
    allowOptionalName: s.allowOptionalName,
    maxQuestionLength: s.maxQuestionLength,
    queueOrder: s.queueOrder,
    publicUrl: `${baseUrl}/${eventSlug}/s/${s.slug}`,
  };
}

export function isPubliclyVisible(q: Pick<QuestionRow, 'status' | 'mergedIntoId'>): boolean {
  return PUBLIC_STATUSES.includes(q.status) && !q.mergedIntoId;
}

export function publicQuestionDTO(q: QuestionRow): PublicQuestionDTO {
  if (!isPubliclyVisible(q)) throw new Error('Refusing to serialise a non-public question');
  return {
    id: q.id,
    sessionId: q.sessionId,
    body: q.editedBody ?? q.body,
    displayName: q.displayName || 'Anonymous',
    status: q.status as PublicQuestionDTO['status'],
    upvoteCount: q.upvoteCount,
    pinned: q.pinned,
    createdAt: q.createdAt.toISOString(),
    answeredAt: iso(q.answeredAt),
    skippedAt: iso(q.skippedAt),
  };
}

export function staffQuestionDTO(q: QuestionRow): StaffQuestionDTO {
  return {
    id: q.id,
    sessionId: q.sessionId,
    body: q.editedBody ?? q.body,
    originalBody: q.body,
    editedBody: q.editedBody,
    displayName: q.displayName || 'Anonymous',
    status: q.status,
    upvoteCount: q.upvoteCount,
    pinned: q.pinned,
    mergedIntoId: q.mergedIntoId,
    flags: q.flags as FilterFlag[],
    flagMatches: q.flagMatches,
    createdAt: q.createdAt.toISOString(),
    answeredAt: iso(q.answeredAt),
    skippedAt: iso(q.skippedAt),
  };
}

export function myQuestionDTO(q: QuestionRow, effectiveStatus = q.status): MyQuestionDTO {
  return {
    id: q.id,
    clientRef: q.clientRef,
    body: q.body,
    status: effectiveStatus,
    createdAt: q.createdAt.toISOString(),
  };
}

export function staffUserDTO(u: StaffUserRow): StaffUserDTO {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
  };
}
