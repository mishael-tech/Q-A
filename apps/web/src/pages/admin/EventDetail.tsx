import { useEffect, useState, type DragEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'wouter';
import type { EventDTO, SessionDTO } from '@askbox/shared';
import { download, staffApi } from '../../lib/api';
import { formatTime } from '../../lib/theme';
import { ErrorBox, Spinner, StatusPill, Toggle } from '../../components/ui';
import { slugify } from './AdminApp';

interface Detail {
  event: EventDTO;
  sessions: SessionDTO[];
}

const TABS = ['Details', 'Sessions', 'QR & print', 'Exports', 'Stats'] as const;
type Tab = (typeof TABS)[number];

export default function EventDetail({ eventId }: { eventId: string }) {
  const [tab, setTab] = useState<Tab>('Sessions');
  const q = useQuery({
    queryKey: ['admin-event', eventId],
    queryFn: () => staffApi<Detail>(`/api/admin/events/${eventId}`),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />;
  const { event, sessions } = q.data;

  return (
    <div>
      <Link href="/admin" className="text-sm text-stone-500 hover:underline">
        ← Events
      </Link>
      <div className="mt-1 mb-4 flex flex-wrap items-center gap-3">
        <span
          className="h-5 w-5 rounded-full"
          style={{ background: event.primaryColor }}
          aria-hidden
        />
        <h1 className="text-2xl font-bold">{event.name}</h1>
        <StatusPill status={event.status} />
        <a
          href={event.publicUrl}
          target="_blank"
          rel="noreferrer"
          className="text-sm text-stone-500 hover:underline"
        >
          {event.publicUrl.replace(/^https?:\/\//, '')} ↗
        </a>
      </div>
      <nav
        className="mb-5 flex gap-1 overflow-x-auto border-b border-stone-200 dark:border-stone-800"
        role="tablist"
      >
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-semibold whitespace-nowrap ${tab === t ? 'border-brand text-brand' : 'border-transparent text-stone-500'}`}
          >
            {t}
          </button>
        ))}
      </nav>
      {tab === 'Details' && <Details event={event} />}
      {tab === 'Sessions' && <Sessions event={event} sessions={sessions} />}
      {tab === 'QR & print' && <QrPrint event={event} sessions={sessions} />}
      {tab === 'Exports' && <Exports event={event} sessions={sessions} />}
      {tab === 'Stats' && <Stats eventId={event.id} />}
    </div>
  );
}

function useInvalidateEvent(eventId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['admin-event', eventId] });
    void qc.invalidateQueries({ queryKey: ['admin-events'] });
  };
}

// ---------------------------------------------------------------------------------------

function Details({ event }: { event: EventDTO }) {
  const invalidate = useInvalidateEvent(event.id);
  const [, navigate] = useLocation();
  const [form, setForm] = useState({
    name: event.name,
    slug: event.slug,
    date: event.date,
    venue: event.venue,
    primaryColor: event.primaryColor,
    status: event.status,
  });
  const [logoError, setLogoError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      staffApi<EventDTO>(`/api/admin/events/${event.id}`, { method: 'PATCH', body: form }),
    onSuccess: invalidate,
  });
  const logo = useMutation({
    mutationFn: (dataUrl: string | null) =>
      staffApi<EventDTO>(`/api/admin/events/${event.id}/logo`, {
        method: 'PUT',
        body: { dataUrl },
      }),
    onSuccess: invalidate,
    onError: (e) => setLogoError(e.message),
  });
  const rotate = useMutation({
    mutationFn: () => staffApi(`/api/admin/events/${event.id}/rotate-salt`, { method: 'POST' }),
  });
  const del = useMutation({
    mutationFn: () => staffApi(`/api/admin/events/${event.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      invalidate();
      navigate('/admin');
    },
  });

  function onLogo(file: File | undefined) {
    setLogoError(null);
    if (!file) return;
    if (file.size > 256 * 1024) return setLogoError('Logo must be under 256 KB.');
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type))
      return setLogoError('Use PNG, JPEG, WebP or SVG.');
    const r = new FileReader();
    r.onload = () => logo.mutate(String(r.result));
    r.readAsDataURL(file);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form className="card space-y-3 p-5" onSubmit={submit}>
        <h2 className="text-lg font-bold">Event details</h2>
        <div>
          <label className="label" htmlFor="d-name">
            Name
          </label>
          <input
            id="d-name"
            className="input"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="d-slug">
            Short link (changing it breaks printed QR codes!)
          </label>
          <input
            id="d-slug"
            className="input"
            value={form.slug}
            onChange={(e) => setForm({ ...form, slug: e.target.value })}
            required
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="d-date">
              Date
            </label>
            <input
              id="d-date"
              type="date"
              className="input"
              value={form.date}
              onChange={(e) => setForm({ ...form, date: e.target.value })}
            />
          </div>
          <div>
            <label className="label" htmlFor="d-venue">
              Venue
            </label>
            <input
              id="d-venue"
              className="input"
              value={form.venue}
              onChange={(e) => setForm({ ...form, venue: e.target.value })}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="d-color">
              Brand colour
            </label>
            <input
              id="d-color"
              type="color"
              className="h-11 w-full cursor-pointer rounded-xl"
              value={form.primaryColor}
              onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
            />
          </div>
          <div>
            <label className="label" htmlFor="d-status">
              Status
            </label>
            <select
              id="d-status"
              className="input"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value as EventDTO['status'] })}
            >
              <option value="draft">Draft (hidden from the public)</option>
              <option value="live">Live</option>
              <option value="archived">Archived (read-only)</option>
            </select>
          </div>
        </div>
        {save.error && <p className="text-sm text-red-600">{save.error.message}</p>}
        <button className="btn-primary" disabled={save.isPending}>
          {save.isSuccess && !save.isPending ? 'Saved ✓' : 'Save'}
        </button>
      </form>

      <div className="space-y-6">
        <section className="card space-y-3 p-5">
          <h2 className="text-lg font-bold">Logo</h2>
          {event.hasLogo ? (
            <img
              src={`/api/public/events/${event.slug}/logo?v=${Date.now()}`}
              alt="Event logo"
              className="h-20 w-20 rounded-xl bg-white object-contain"
            />
          ) : (
            <p className="text-sm text-stone-500">
              No logo yet. PNG or JPEG also appear on printed table cards.
            </p>
          )}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            onChange={(e) => onLogo(e.target.files?.[0])}
            className="block text-sm"
          />
          {event.hasLogo && (
            <button className="btn-ghost min-h-9 px-3" onClick={() => logo.mutate(null)}>
              Remove logo
            </button>
          )}
          {logoError && <p className="text-sm text-red-600">{logoError}</p>}
        </section>
        <section className="card space-y-3 border-red-200 p-5 dark:border-red-900">
          <h2 className="text-lg font-bold text-red-700 dark:text-red-400">Danger zone</h2>
          <p className="text-sm text-stone-500">
            Rotating the anonymity salt unlinks every device from its past questions and upvotes for
            this event. People lose "Your questions" and can upvote again. Use it after the event if
            you want to cut those links for good.
          </p>
          <button
            className="btn-ghost"
            onClick={() => confirm('Rotate the anonymity salt for this event?') && rotate.mutate()}
          >
            {rotate.isSuccess ? 'Salt rotated ✓' : 'Rotate anonymity salt'}
          </button>
          <button
            className="btn-danger"
            onClick={() =>
              prompt(`Type the event slug "${event.slug}" to delete everything`) === event.slug &&
              del.mutate()
            }
          >
            Delete event and all questions
          </button>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

function Sessions({ event, sessions }: { event: EventDTO; sessions: SessionDTO[] }) {
  const invalidate = useInvalidateEvent(event.id);
  const [order, setOrder] = useState(sessions);
  const [dragging, setDragging] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => setOrder(sessions), [sessions]);

  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      staffApi(`/api/admin/events/${event.id}/sessions/reorder`, { body: { sessionIds: ids } }),
    onSuccess: invalidate,
  });
  const create = useMutation({
    mutationFn: (body: { title: string; slug: string }) =>
      staffApi<SessionDTO>(`/api/admin/events/${event.id}/sessions`, { body }),
    onSuccess: (s) => {
      invalidate();
      setEditing(s.id);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      staffApi<{ ok: true; deletedQuestions: number }>(`/api/admin/sessions/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (_r, id) => {
      if (editing === id) setEditing(null);
      invalidate();
    },
  });
  const [newTitle, setNewTitle] = useState('');

  function confirmDelete(s: SessionDTO) {
    const typed = prompt(
      `Delete "${s.title}"?

This permanently removes the session and ALL of its questions and upvotes. ` +
        `Export them first if you need a record.

Type the session slug "${s.slug}" to confirm:`,
    );
    if (typed === null) return;
    if (typed.trim() !== s.slug) {
      alert('The slug did not match, so nothing was deleted.');
      return;
    }
    remove.mutate(s.id);
  }

  function move(id: string, to: number) {
    const from = order.findIndex((s) => s.id === id);
    if (from < 0 || to < 0 || to >= order.length || from === to) return;
    const next = order.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setOrder(next);
    reorder.mutate(next.map((s) => s.id));
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-500">
        Drag to reorder (or use the arrows). The event link <strong>/{event.slug}</strong> always
        shows whichever session is open. Use <strong>Edit</strong> to change a session&apos;s title,
        link, speakers, time or settings, and <strong>Delete</strong> to remove it.
      </p>
      {remove.error && (
        <p className="text-sm text-red-600" role="alert">
          {remove.error.message}
        </p>
      )}
      <ol className="space-y-2">
        {order.map((s, i) => (
          <li
            key={s.id}
            draggable
            onDragStart={(e: DragEvent) => {
              setDragging(s.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => dragging && move(dragging, i)}
            onDragEnd={() => setDragging(null)}
            className={`card ${dragging === s.id ? 'opacity-50' : ''}`}
          >
            <div className="flex flex-wrap items-center gap-3 p-3">
              <span className="cursor-grab px-1 text-stone-400" aria-hidden title="Drag to reorder">
                ⋮⋮
              </span>
              <span className="flex flex-col">
                <button
                  className="text-xs text-stone-500 disabled:opacity-30"
                  disabled={i === 0}
                  onClick={() => move(s.id, i - 1)}
                  aria-label="Move up"
                >
                  ▲
                </button>
                <button
                  className="text-xs text-stone-500 disabled:opacity-30"
                  disabled={i === order.length - 1}
                  onClick={() => move(s.id, i + 1)}
                  aria-label="Move down"
                >
                  ▼
                </button>
              </span>
              <span className="w-16 text-sm text-stone-500">{formatTime(s.startsAt)}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{s.title}</span>
                <span className="block truncate text-xs text-stone-500">
                  /{event.slug}/s/{s.slug} {s.speakers && `· ${s.speakers}`}
                </span>
              </span>
              <StatusPill status={s.status} />
              <Link href={`/staff/sessions/${s.id}`} className="btn-ghost min-h-9 px-3 text-xs">
                Moderate
              </Link>
              <button
                className="btn-ghost min-h-9 px-3 text-xs"
                aria-expanded={editing === s.id}
                onClick={() => setEditing(editing === s.id ? null : s.id)}
              >
                {editing === s.id ? 'Close editor' : '✎ Edit'}
              </button>
              <button
                className="btn-ghost min-h-9 px-3 text-xs text-red-600 disabled:opacity-40"
                disabled={s.status === 'open' || (remove.isPending && remove.variables === s.id)}
                title={s.status === 'open' ? 'Close the session before deleting it' : undefined}
                onClick={() => confirmDelete(s)}
              >
                {remove.isPending && remove.variables === s.id ? 'Deleting…' : 'Delete'}
              </button>
            </div>
            {editing === s.id && (
              <SessionEditor
                key={s.id}
                session={s}
                onSaved={invalidate}
                onClose={() => setEditing(null)}
              />
            )}
          </li>
        ))}
      </ol>
      <form
        className="card flex flex-wrap gap-2 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (newTitle.trim().length < 2) return;
          create.mutate({
            title: newTitle.trim(),
            slug: slugify(newTitle) || `session-${order.length + 1}`,
          });
          setNewTitle('');
        }}
      >
        <input
          className="input flex-1"
          placeholder="New session title"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <button className="btn-primary">Add session</button>
        {create.error && <p className="w-full text-sm text-red-600">{create.error.message}</p>}
      </form>
    </div>
  );
}

function SessionEditor({
  session,
  onSaved,
  onClose,
}: {
  session: SessionDTO;
  onSaved: () => void;
  onClose: () => void;
}) {
  const [f, setF] = useState({ ...session, startsAt: toLocalInput(session.startsAt) });
  const save = useMutation({
    mutationFn: () =>
      staffApi<SessionDTO>(`/api/admin/sessions/${session.id}`, {
        method: 'PATCH',
        body: {
          title: f.title,
          slug: f.slug,
          speakers: f.speakers,
          startsAt: fromLocalInput(f.startsAt),
          status: f.status,
          moderationEnabled: f.moderationEnabled,
          upvotesEnabled: f.upvotesEnabled,
          allowOptionalName: f.allowOptionalName,
          maxQuestionLength: Number(f.maxQuestionLength),
          queueOrder: f.queueOrder,
        },
      }),
    onSuccess: onSaved,
  });

  return (
    <form
      className="grid gap-3 border-t border-stone-200 p-4 sm:grid-cols-2 dark:border-stone-800"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <label className="label">Title</label>
        <input
          className="input"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          required
        />
      </div>
      <div>
        <label className="label">Link slug</label>
        <input
          className="input"
          value={f.slug}
          onChange={(e) => setF({ ...f, slug: e.target.value })}
          required
        />
      </div>
      <div>
        <label className="label">Speaker(s)</label>
        <input
          className="input"
          value={f.speakers}
          onChange={(e) => setF({ ...f, speakers: e.target.value })}
        />
      </div>
      <div>
        <label className="label">Starts at</label>
        <input
          type="datetime-local"
          className="input"
          value={f.startsAt}
          onChange={(e) => setF({ ...f, startsAt: e.target.value })}
        />
      </div>
      <div>
        <label className="label">Status</label>
        <select
          className="input"
          value={f.status}
          onChange={(e) => setF({ ...f, status: e.target.value as SessionDTO['status'] })}
        >
          <option value="scheduled">Scheduled</option>
          <option value="open">Open (taking questions)</option>
          <option value="closed">Closed</option>
        </select>
      </div>
      <div>
        <label className="label">Max question length</label>
        <input
          type="number"
          min={50}
          max={1000}
          className="input"
          value={f.maxQuestionLength}
          onChange={(e) => setF({ ...f, maxQuestionLength: Number(e.target.value) })}
        />
      </div>
      <Toggle
        label="Moderation"
        checked={f.moderationEnabled}
        onChange={(v) => setF({ ...f, moderationEnabled: v })}
      />
      <Toggle
        label="Upvotes & public feed"
        checked={f.upvotesEnabled}
        onChange={(v) => setF({ ...f, upvotesEnabled: v })}
      />
      <Toggle
        label="Allow optional names"
        checked={f.allowOptionalName}
        onChange={(v) => setF({ ...f, allowOptionalName: v })}
      />
      <div>
        <label className="label">Reader queue order</label>
        <select
          className="input"
          value={f.queueOrder}
          onChange={(e) => setF({ ...f, queueOrder: e.target.value as SessionDTO['queueOrder'] })}
        >
          <option value="upvotes">Pinned, then most upvoted</option>
          <option value="time">Pinned, then oldest first</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <button className="btn-primary" disabled={save.isPending}>
          {save.isSuccess && !save.isPending ? 'Saved ✓' : 'Save session'}
        </button>
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        {save.error && <span className="text-sm text-red-600">{save.error.message}</span>}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------------------

function QrPrint({ event, sessions }: { event: EventDTO; sessions: SessionDTO[] }) {
  const [copies, setCopies] = useState(4);
  const [busy, setBusy] = useState<string | null>(null);
  const get = async (key: string, path: string) => {
    setBusy(key);
    try {
      await download(path);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setBusy(null);
    }
  };
  const base = `/api/admin/events/${event.id}`;
  const row = (label: string, url: string, query: string, key: string) => (
    <div className="card flex flex-wrap items-center gap-3 p-4">
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{label}</span>
        <span className="block text-xs break-all text-stone-500">{url}</span>
      </span>
      <button
        className="btn-ghost min-h-9 px-3 text-xs"
        disabled={!!busy}
        onClick={() => void get(`${key}png`, `${base}/qr.png${query}`)}
      >
        QR PNG
      </button>
      <button
        className="btn-ghost min-h-9 px-3 text-xs"
        disabled={!!busy}
        onClick={() => void get(`${key}svg`, `${base}/qr.svg${query}`)}
      >
        QR SVG
      </button>
      <button
        className="btn-primary min-h-9 px-3 text-xs"
        disabled={!!busy}
        onClick={() =>
          void get(
            `${key}pdf`,
            `${base}/table-cards.pdf${query}${query ? '&' : '?'}copies=${copies}`,
          )
        }
      >
        {busy === `${key}pdf` ? 'Generating…' : 'Table cards (A6 PDF)'}
      </button>
    </div>
  );
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
      <div className="space-y-3">
        <p className="text-sm text-stone-500">
          Print the <strong>event QR</strong> on table cards and the screen. It always points at
          whichever session is live. Session QRs link to one session only.
        </p>
        <label className="flex items-center gap-2 text-sm">
          Table cards per PDF
          <input
            type="number"
            min={1}
            max={50}
            value={copies}
            onChange={(e) => setCopies(Number(e.target.value) || 1)}
            className="input w-20 py-1.5"
          />
        </label>
        {row('Event QR (recommended)', event.publicUrl, '', 'event')}
        {sessions.map((s) => (
          <div key={s.id}>{row(s.title, s.publicUrl, `?session=${s.id}`, s.id)}</div>
        ))}
      </div>
      <aside className="card h-fit p-4 text-center">
        <img
          src={`/api/public/events/${event.slug}/qr.svg`}
          alt="Event QR code"
          className="mx-auto w-full max-w-60 rounded-xl bg-white p-2"
        />
        <p className="mt-2 text-sm font-semibold break-all">
          {event.publicUrl.replace(/^https?:\/\//, '')}
        </p>
        {event.status === 'draft' && (
          <p className="mt-2 text-xs text-amber-600">
            This event is a draft, so its public page and QR preview are hidden until it is live.
          </p>
        )}
      </aside>
    </div>
  );
}

function Exports({ event, sessions }: { event: EventDTO; sessions: SessionDTO[] }) {
  const [session, setSession] = useState('');
  const [scope, setScope] = useState<'public' | 'answered' | 'all'>('public');
  const qs = `?scope=${scope}${session ? `&session=${session}` : ''}`;
  return (
    <div className="card max-w-xl space-y-4 p-5">
      <p className="text-sm text-stone-500">
        Exports contain the question text (moderator-edited version), status, upvotes and times.
        They never include names or any device data. Useful for a post-event FAQ.
      </p>
      <div>
        <label className="label" htmlFor="x-session">
          Session
        </label>
        <select
          id="x-session"
          className="input"
          value={session}
          onChange={(e) => setSession(e.target.value)}
        >
          <option value="">All sessions</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="x-scope">
          Which questions
        </label>
        <select
          id="x-scope"
          className="input"
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
        >
          <option value="public">Approved & answered</option>
          <option value="answered">Answered only</option>
          <option value="all">Everything (incl. pending & rejected)</option>
        </select>
      </div>
      <div className="flex gap-2">
        <button
          className="btn-primary"
          onClick={() => void download(`/api/admin/events/${event.id}/export.csv${qs}`)}
        >
          Download CSV
        </button>
        <button
          className="btn-ghost"
          onClick={() => void download(`/api/admin/events/${event.id}/export.pdf${qs}`)}
        >
          Download PDF
        </button>
      </div>
    </div>
  );
}

interface StatsData {
  sessions: {
    sessionId: string;
    title: string;
    total: number;
    byStatus: Record<string, number>;
    merged: number;
    approvalRate: number | null;
    upvotes: number;
  }[];
  totals: { questions: number; approvalRate: number | null; upvotes: number };
  timeline: { at: string; count: number }[];
  peak: { at: string; count: number } | null;
}

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);

function Stats({ eventId }: { eventId: string }) {
  const q = useQuery({
    queryKey: ['admin-stats', eventId],
    queryFn: () => staffApi<StatsData>(`/api/admin/events/${eventId}/stats`),
    refetchInterval: 30_000,
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const { totals, sessions, timeline, peak } = q.data;
  const max = Math.max(1, ...timeline.map((t) => t.count));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Questions', totals.questions],
          ['Approval rate', pct(totals.approvalRate)],
          ['Upvotes', totals.upvotes],
          ['Peak (15 min)', peak ? `${peak.count} at ${formatTime(peak.at)}` : '—'],
        ].map(([label, value]) => (
          <div key={label} className="card p-4">
            <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">{label}</p>
            <p className="mt-1 text-2xl font-bold">{value}</p>
          </div>
        ))}
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-stone-500 uppercase">
            <tr>
              <th className="p-3">Session</th>
              <th className="p-3 text-right">Total</th>
              <th className="p-3 text-right">Pending</th>
              <th className="p-3 text-right">Approved</th>
              <th className="p-3 text-right">Answered</th>
              <th className="p-3 text-right">Rejected</th>
              <th className="p-3 text-right">Merged</th>
              <th className="p-3 text-right">Approval</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-200 dark:divide-stone-800">
            {sessions.map((s) => (
              <tr key={s.sessionId}>
                <td className="p-3 font-medium">{s.title}</td>
                <td className="p-3 text-right tabular-nums">{s.total}</td>
                <td className="p-3 text-right tabular-nums">{s.byStatus.pending}</td>
                <td className="p-3 text-right tabular-nums">
                  {(s.byStatus.approved ?? 0) + (s.byStatus.answering ?? 0)}
                </td>
                <td className="p-3 text-right tabular-nums">{s.byStatus.answered}</td>
                <td className="p-3 text-right tabular-nums">{s.byStatus.rejected}</td>
                <td className="p-3 text-right tabular-nums">{s.merged}</td>
                <td className="p-3 text-right tabular-nums">{pct(s.approvalRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="card p-4">
        <h3 className="mb-3 font-bold">Submissions per 15 minutes</h3>
        {timeline.length === 0 && <p className="text-sm text-stone-500">No questions yet.</p>}
        <ul className="space-y-1">
          {timeline.map((t) => (
            <li key={t.at} className="flex items-center gap-3 text-sm">
              <span className="w-20 shrink-0 text-stone-500 tabular-nums">{formatTime(t.at)}</span>
              <span className="h-5 flex-1">
                <span
                  className="bg-brand block h-full rounded-r"
                  style={{ width: `${(t.count / max) * 100}%`, minWidth: 4 }}
                />
              </span>
              <span
                className={`w-10 text-right tabular-nums ${peak?.at === t.at ? 'font-bold' : ''}`}
              >
                {t.count}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
