import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { EventDTO } from '@askbox/shared';
import { useTheme } from '../lib/theme';

export function Spinner({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity=".25" strokeWidth="4" />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FullPageSpinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-dvh items-center justify-center gap-3 text-stone-500" role="status">
      <Spinner /> {label}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className="card m-4 p-5 text-center" role="alert">
      <p className="font-medium">{msg}</p>
      {onRetry && (
        <button className="btn-ghost mt-3" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function ThemeToggle({ className = '' }: { className?: string }) {
  const [dark, toggle] = useTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      className={`inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 ${className}`}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={dark ? 'Light theme' : 'Dark theme'}
    >
      {dark ? (
        <svg
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden
        >
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-stone-500">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50 ${
          checked ? 'bg-brand' : 'bg-stone-300 dark:bg-stone-700'
        }`}
      >
        <span
          className={`absolute top-1 left-1 h-5 w-5 rounded-full bg-white shadow transition ${
            checked ? 'translate-x-5' : ''
          }`}
        />
      </button>
    </label>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={`m-auto w-[calc(100%-2rem)] rounded-2xl bg-white p-0 text-stone-900 backdrop:bg-black/50 dark:bg-stone-900 dark:text-stone-100 ${
        wide ? 'max-w-2xl' : 'max-w-md'
      }`}
    >
      {open && (
        <div className="p-5">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="text-lg font-bold">{title}</h2>
            <button className="btn-ghost h-9 min-h-9 w-9 px-0" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

export function EventBadge({ event, size = 'md' }: { event: EventDTO; size?: 'md' | 'lg' }) {
  const dim = size === 'lg' ? 'h-16 w-16 text-2xl' : 'h-10 w-10 text-base';
  return event.hasLogo ? (
    <img
      src={`/api/public/events/${event.slug}/logo`}
      alt=""
      className={`${dim} shrink-0 rounded-xl bg-white object-contain`}
    />
  ) : (
    <span
      className={`${dim} bg-brand text-brand-contrast inline-flex shrink-0 items-center justify-center rounded-xl font-black`}
    >
      {event.name.slice(0, 1)}
    </span>
  );
}

export function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    answering: 'bg-brand text-brand-contrast',
    answered: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300',
    rejected: 'bg-stone-200 text-stone-600 dark:bg-stone-800 dark:text-stone-400',
    open: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    scheduled: 'bg-stone-200 text-stone-700 dark:bg-stone-800 dark:text-stone-300',
    closed: 'bg-stone-200 text-stone-600 dark:bg-stone-800 dark:text-stone-400',
    live: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    draft: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    archived: 'bg-stone-200 text-stone-600 dark:bg-stone-800 dark:text-stone-400',
  };
  return <span className={`pill ${map[status] ?? map.scheduled}`}>{status}</span>;
}

export function ConnectionBanner({ connected }: { connected: boolean }) {
  // Only show after a few seconds offline, so the first connect doesn't flash a warning.
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (connected) {
      setShow(false);
      return;
    }
    const t = setTimeout(() => setShow(true), 4000);
    return () => clearTimeout(t);
  }, [connected]);
  if (!show) return null;
  return (
    <div
      className="bg-amber-100 px-4 py-1.5 text-center text-xs font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-200"
      role="status"
    >
      Reconnecting… updates every 10 seconds until the live connection is back.
    </div>
  );
}
