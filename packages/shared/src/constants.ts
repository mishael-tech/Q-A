export const QUESTION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'answering',
  'answered',
] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

/** Statuses that may ever be shown to the public (audience feed, reader, screen). */
export const PUBLIC_STATUSES: readonly QuestionStatus[] = ['approved', 'answering', 'answered'];

export const SESSION_STATUSES = ['scheduled', 'open', 'closed'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const EVENT_STATUSES = ['draft', 'live', 'archived'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const STAFF_ROLES = ['admin', 'moderator', 'reader'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const QUEUE_ORDERS = ['upvotes', 'time'] as const;
export type QueueOrder = (typeof QUEUE_ORDERS)[number];

export const FILTER_FLAGS = ['profanity', 'phone', 'email', 'link', 'handle'] as const;
export type FilterFlag = (typeof FILTER_FLAGS)[number];

export const LIMITS = {
  defaultMaxQuestionLength: 300,
  absoluteMaxQuestionLength: 1000,
  minQuestionLength: 3,
  maxDisplayNameLength: 40,
  /** Server-side body size cap for any JSON request (bytes). */
  maxBodyBytes: 16 * 1024,
  maxLogoBytes: 256 * 1024,
} as const;

export const RATE_LIMITS = {
  submitPerMinute: 5,
  submitPerHour: 30,
  upvotePerMinute: 60,
  loginPer15Min: 10,
} as const;

/** Header the audience client uses to send its anonymous device token. */
export const ANON_TOKEN_HEADER = 'x-anon-token';
export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_COOKIE = 'askbox_csrf';
export const REFRESH_COOKIE = 'askbox_refresh';

export const rooms = {
  sessionPublic: (sessionId: string) => `session:${sessionId}:public`,
  sessionStaff: (sessionId: string) => `session:${sessionId}:staff`,
  eventPublic: (eventId: string) => `event:${eventId}:public`,
  eventScreen: (eventId: string) => `event:${eventId}:screen`,
} as const;

/** Socket.IO event names (server → client). */
export const WS = {
  questionUpsert: 'question:upsert',
  questionRemove: 'question:remove',
  questionVotes: 'question:votes',
  sessionUpdate: 'session:update',
  eventUpdate: 'event:update',
  screenUpdate: 'screen:update',
  /** Client → server */
  join: 'join',
  leave: 'leave',
} as const;
