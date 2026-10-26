import { describe, expect, it } from 'vitest';
import {
  QUESTION_STATUSES,
  TRANSITIONS,
  assertTransition,
  canTransition,
  compareQueue,
  initialStatus,
  InvalidTransitionError,
  type SortableQuestion,
} from '../src';

describe('question state transitions', () => {
  it('lets moderators approve or reject pending questions', () => {
    expect(canTransition('pending', 'approved')).toBe(true);
    expect(canTransition('pending', 'rejected')).toBe(true);
  });

  it('never lets a pending question jump straight to the reader states', () => {
    expect(canTransition('pending', 'answering')).toBe(false);
    expect(canTransition('pending', 'answered')).toBe(false);
  });

  it('supports the reader flow approved → answering → answered', () => {
    expect(canTransition('approved', 'answering')).toBe(true);
    expect(canTransition('answering', 'answered')).toBe(true);
  });

  it('lets the reader skip a question that is being answered', () => {
    expect(canTransition('answering', 'approved')).toBe(true);
  });

  it('lets staff undo "answered" and un-reject', () => {
    expect(canTransition('answered', 'approved')).toBe(true);
    expect(canTransition('rejected', 'approved')).toBe(true);
  });

  it('does not allow rejecting a question while it is read aloud', () => {
    expect(canTransition('answering', 'rejected')).toBe(false);
  });

  it('never has self-transitions', () => {
    for (const s of QUESTION_STATUSES) expect(TRANSITIONS[s]).not.toContain(s);
  });

  it('throws a typed error for invalid transitions', () => {
    expect(() => assertTransition('answered', 'pending')).toThrow(InvalidTransitionError);
    expect(() => assertTransition('pending', 'approved')).not.toThrow();
  });

  it('picks the initial status from moderation and filter flags', () => {
    expect(initialStatus({ moderationEnabled: true, flagged: false })).toBe('pending');
    expect(initialStatus({ moderationEnabled: true, flagged: true })).toBe('pending');
    expect(initialStatus({ moderationEnabled: false, flagged: false })).toBe('approved');
    expect(initialStatus({ moderationEnabled: false, flagged: true })).toBe('pending');
  });
});

describe('queue ordering', () => {
  const q = (id: string, over: Partial<SortableQuestion> = {}): SortableQuestion => ({
    id,
    status: 'approved',
    pinned: false,
    upvoteCount: 0,
    createdAt: '2026-12-11T19:00:00.000Z',
    skippedAt: null,
    ...over,
  });

  it('orders answering, then pinned, then by upvotes', () => {
    const list = [
      q('a', { upvoteCount: 10 }),
      q('b', { pinned: true }),
      q('c', { status: 'answering' }),
      q('d', { upvoteCount: 3 }),
    ].sort(compareQueue('upvotes'));
    expect(list.map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
  });

  it('orders by time when asked and puts skipped questions last', () => {
    const list = [
      q('late', { createdAt: '2026-12-11T19:05:00.000Z' }),
      q('skipped', {
        createdAt: '2026-12-11T18:00:00.000Z',
        skippedAt: '2026-12-11T19:10:00.000Z',
      }),
      q('early', { createdAt: '2026-12-11T19:01:00.000Z', upvoteCount: 0 }),
    ].sort(compareQueue('time'));
    expect(list.map((x) => x.id)).toEqual(['early', 'late', 'skipped']);
  });
});
