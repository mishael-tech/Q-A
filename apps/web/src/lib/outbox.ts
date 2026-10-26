import { useSyncExternalStore } from 'react';
import type { MyQuestionDTO } from '@askbox/shared';
import { api, ApiError } from './api';
import { store } from './storage';

/**
 * Offline-safe submission queue. Every question is written to localStorage *before* it is
 * sent, retried with backoff until the server confirms it, and de-duplicated server-side by
 * `clientRef`. A typed question is never lost.
 */
export interface OutboxItem {
  clientRef: string;
  sessionId: string;
  body: string;
  displayName: string | null;
  website?: string;
  queuedAt: number;
  attempts: number;
  /** Permanent failure (e.g. session closed). The text stays so the user can copy it. */
  error?: string;
  nextAttemptAt?: number;
}

const KEY = 'askbox.outbox';
let items: OutboxItem[] = store.get<OutboxItem[]>(KEY, []);
const listeners = new Set<() => void>();
const sentListeners = new Set<(q: MyQuestionDTO, item: OutboxItem) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;

function save() {
  store.set(KEY, items);
  for (const l of listeners) l();
}

export function enqueue(item: Omit<OutboxItem, 'queuedAt' | 'attempts'>) {
  items = [...items, { ...item, queuedAt: Date.now(), attempts: 0 }];
  save();
  void flush();
}

export function dismiss(clientRef: string) {
  items = items.filter((i) => i.clientRef !== clientRef);
  save();
}

export function onSent(l: (q: MyQuestionDTO, item: OutboxItem) => void) {
  sentListeners.add(l);
  return () => {
    sentListeners.delete(l);
  };
}

const BACKOFF = [1500, 3000, 6000, 10_000, 20_000, 30_000];

function schedule(ms: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, ms);
}

export async function flush(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    for (const item of [...items]) {
      if (item.error) continue;
      if (item.nextAttemptAt && item.nextAttemptAt > Date.now()) continue;
      try {
        const q = await api<MyQuestionDTO>(`/api/public/sessions/${item.sessionId}/questions`, {
          auth: 'device',
          body: {
            body: item.body,
            displayName: item.displayName,
            clientRef: item.clientRef,
            ...(item.website ? { website: item.website } : {}),
          },
          timeoutMs: 20_000,
        });
        items = items.filter((i) => i.clientRef !== item.clientRef);
        save();
        for (const l of sentListeners) l(q, item);
      } catch (err) {
        const e = err instanceof ApiError ? err : new ApiError(0, 'network', 'Network error');
        items = items.map((i) => {
          if (i.clientRef !== item.clientRef) return i;
          if (e.retryable) {
            const wait = e.retryAfter
              ? e.retryAfter * 1000
              : BACKOFF[Math.min(i.attempts, BACKOFF.length - 1)]!;
            return { ...i, attempts: i.attempts + 1, nextAttemptAt: Date.now() + wait };
          }
          return { ...i, attempts: i.attempts + 1, error: e.message };
        });
        save();
      }
    }
  } finally {
    flushing = false;
  }
  const pending = items.filter((i) => !i.error);
  if (pending.length) {
    const soonest = Math.min(...pending.map((i) => i.nextAttemptAt ?? Date.now()));
    schedule(Math.max(500, soonest - Date.now()));
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    items = items.map((i) => ({ ...i, nextAttemptAt: undefined }));
    void flush();
  });
  // Resume anything left over from a previous visit (closed tab, dead battery, etc.).
  setTimeout(() => void flush(), 500);
}

export function useOutbox(sessionId: string): OutboxItem[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => items,
  ).filter((i) => i.sessionId === sessionId);
}
