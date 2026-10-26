import type { QuestionStatus } from './constants';

/**
 * Allowed question status transitions. The server is authoritative and checks every
 * change against this table; clients use it to decide which buttons to show.
 */
export const TRANSITIONS: Readonly<Record<QuestionStatus, readonly QuestionStatus[]>> = {
  pending: ['approved', 'rejected'],
  approved: ['answering', 'answered', 'rejected', 'pending'],
  answering: ['answered', 'approved'],
  answered: ['approved'],
  rejected: ['approved', 'pending'],
};

export function canTransition(from: QuestionStatus, to: QuestionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: QuestionStatus,
    public readonly to: QuestionStatus,
  ) {
    super(`Cannot move a question from "${from}" to "${to}"`);
    this.name = 'InvalidTransitionError';
  }
}

export function assertTransition(from: QuestionStatus, to: QuestionStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/** Status a brand-new question gets, given the session settings and the filter result. */
export function initialStatus(opts: {
  moderationEnabled: boolean;
  flagged: boolean;
}): QuestionStatus {
  if (opts.moderationEnabled) return 'pending';
  // Without moderation, questions go live unless the filter flagged them (held for review).
  return opts.flagged ? 'pending' : 'approved';
}

/** What the asker sees for their own question. Rejections are never explained. */
export function audienceStatusLabel(status: QuestionStatus): string {
  switch (status) {
    case 'pending':
      return 'Waiting for approval';
    case 'approved':
      return 'Approved';
    case 'answering':
      return 'Being answered now';
    case 'answered':
      return 'Answered';
    case 'rejected':
      return 'Not selected';
  }
}

export interface SortableQuestion {
  id: string;
  status: QuestionStatus;
  pinned: boolean;
  upvoteCount: number;
  createdAt: string;
  skippedAt: string | null;
}

/**
 * Queue order used by the reader view and moderators: the question being answered first,
 * then pinned, then not-skipped before skipped, then by upvotes or time.
 */
export function compareQueue(order: 'upvotes' | 'time') {
  return (a: SortableQuestion, b: SortableQuestion): number => {
    const ans = Number(b.status === 'answering') - Number(a.status === 'answering');
    if (ans) return ans;
    const pin = Number(b.pinned) - Number(a.pinned);
    if (pin) return pin;
    if (!!a.skippedAt !== !!b.skippedAt) return a.skippedAt ? 1 : -1;
    if (a.skippedAt && b.skippedAt && a.skippedAt !== b.skippedAt)
      return a.skippedAt < b.skippedAt ? -1 : 1;
    if (order === 'upvotes' && a.upvoteCount !== b.upvoteCount)
      return b.upvoteCount - a.upvoteCount;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  };
}
