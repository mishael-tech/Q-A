import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Route, Switch, useLocation } from 'wouter';
import type { EventDTO, StaffRole, StaffUserDTO } from '@askbox/shared';
import { staffApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { ErrorBox, Modal, Spinner, StatusPill } from '../../components/ui';
import EventDetail from './EventDetail';

export default function AdminApp() {
  return (
    <Switch>
      <Route path="/admin">{() => <EventsList />}</Route>
      <Route path="/admin/events/:id">{(p) => <EventDetail eventId={p.id} />}</Route>
      <Route path="/admin/staff">{() => <StaffAdmin />}</Route>
      <Route path="/admin/settings">{() => <FilterSettings />}</Route>
    </Switch>
  );
}

export function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// ---------------------------------------------------------------------------------------

function EventsList() {
  const qc = useQueryClient();
  const [, navigate] = useLocation();
  const events = useQuery({
    queryKey: ['admin-events'],
    queryFn: () => staffApi<EventDTO[]>('/api/admin/events'),
  });
  const [form, setForm] = useState({ name: '', slug: '', date: '', venue: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const create = useMutation({
    mutationFn: () => staffApi<EventDTO>('/api/admin/events', { body: form }),
    onSuccess: (e) => {
      void qc.invalidateQueries({ queryKey: ['admin-events'] });
      navigate(`/admin/events/${e.id}`);
    },
  });

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <section>
        <h1 className="mb-4 text-2xl font-bold">Events</h1>
        {events.isLoading && <Spinner />}
        {events.error && <ErrorBox error={events.error} />}
        <ul className="space-y-2">
          {events.data?.map((e) => (
            <li key={e.id}>
              <Link
                href={`/admin/events/${e.id}`}
                className="card flex items-center gap-3 p-4 hover:border-brand"
              >
                <span
                  className="h-4 w-4 rounded-full"
                  style={{ background: e.primaryColor }}
                  aria-hidden
                />
                <span className="flex-1">
                  <span className="block font-semibold">{e.name}</span>
                  <span className="block text-xs text-stone-500">
                    {e.date} · /{e.slug}
                  </span>
                </span>
                <StatusPill status={e.status} />
              </Link>
            </li>
          ))}
          {events.data?.length === 0 && (
            <p className="text-stone-500">No events yet. Create one →</p>
          )}
        </ul>
      </section>
      <form
        className="card h-fit space-y-3 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2 className="text-lg font-bold">New event</h2>
        <div>
          <label className="label" htmlFor="ev-name">
            Name
          </label>
          <input
            id="ev-name"
            className="input"
            required
            value={form.name}
            onChange={(e) =>
              setForm((f) => ({
                ...f,
                name: e.target.value,
                slug: slugTouched ? f.slug : slugify(e.target.value),
              }))
            }
          />
        </div>
        <div>
          <label className="label" htmlFor="ev-slug">
            Short link
          </label>
          <div className="flex items-center gap-1 text-sm text-stone-500">
            <span>/</span>
            <input
              id="ev-slug"
              className="input"
              required
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              value={form.slug}
              onChange={(e) => {
                setSlugTouched(true);
                setForm((f) => ({ ...f, slug: e.target.value }));
              }}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="ev-date">
              Date
            </label>
            <input
              id="ev-date"
              type="date"
              className="input"
              required
              value={form.date}
              onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
            />
          </div>
          <div>
            <label className="label" htmlFor="ev-venue">
              Venue
            </label>
            <input
              id="ev-venue"
              className="input"
              value={form.venue}
              onChange={(e) => setForm((f) => ({ ...f, venue: e.target.value }))}
            />
          </div>
        </div>
        {create.error && <p className="text-sm text-red-600">{create.error.message}</p>}
        <button className="btn-primary w-full" disabled={create.isPending}>
          Create event
        </button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

function StaffAdmin() {
  const qc = useQueryClient();
  const { user: me } = useAuth();
  const staff = useQuery({
    queryKey: ['admin-staff'],
    queryFn: () => staffApi<StaffUserDTO[]>('/api/admin/staff'),
  });
  const [form, setForm] = useState<{ name: string; email: string; role: StaffRole }>({
    name: '',
    email: '',
    role: 'moderator',
  });
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['admin-staff'] });

  const invite = useMutation({
    mutationFn: () =>
      staffApi<{ user: StaffUserDTO; temporaryPassword: string }>('/api/admin/staff', {
        body: form,
      }),
    onSuccess: (r) => {
      setTemp({ email: r.user.email, password: r.temporaryPassword });
      setForm({ name: '', email: '', role: 'moderator' });
      refresh();
    },
  });
  const patch = useMutation({
    mutationFn: (v: { id: string; body: Partial<StaffUserDTO> }) =>
      staffApi(`/api/admin/staff/${v.id}`, { method: 'PATCH', body: v.body }),
    onSuccess: refresh,
    onError: (e) => alert(e.message),
  });
  const reset = useMutation({
    mutationFn: (id: string) =>
      staffApi<{ user: StaffUserDTO; temporaryPassword: string }>(
        `/api/admin/staff/${id}/reset-password`,
        { method: 'POST' },
      ),
    onSuccess: (r) => setTemp({ email: r.user.email, password: r.temporaryPassword }),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    invite.mutate();
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <section>
        <h1 className="mb-1 text-2xl font-bold">Staff</h1>
        <p className="mb-4 text-sm text-stone-500">
          Admins manage everything. Moderators screen questions. Readers only see the reader view.
        </p>
        {staff.isLoading && <Spinner />}
        <div className="card divide-y divide-stone-200 dark:divide-stone-800">
          {staff.data?.map((u) => (
            <div
              key={u.id}
              className={`flex flex-wrap items-center gap-3 p-4 ${u.active ? '' : 'opacity-50'}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">
                  {u.name}{' '}
                  {u.id === me?.id && <span className="text-xs text-stone-500">(you)</span>}
                </span>
                <span className="block text-xs text-stone-500">
                  {u.email}
                  {u.mustChangePassword && ' · temporary password'}
                </span>
              </span>
              <select
                className="input w-auto py-1.5 text-sm"
                value={u.role}
                disabled={u.id === me?.id}
                onChange={(e) =>
                  patch.mutate({ id: u.id, body: { role: e.target.value as StaffRole } })
                }
              >
                <option value="admin">Admin</option>
                <option value="moderator">Moderator</option>
                <option value="reader">Reader</option>
              </select>
              <button
                className="btn-ghost min-h-9 px-3 text-xs"
                onClick={() => confirm(`Reset password for ${u.name}?`) && reset.mutate(u.id)}
              >
                Reset password
              </button>
              {u.id !== me?.id && (
                <button
                  className="btn-ghost min-h-9 px-3 text-xs"
                  onClick={() => patch.mutate({ id: u.id, body: { active: !u.active } })}
                >
                  {u.active ? 'Deactivate' : 'Reactivate'}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
      <form className="card h-fit space-y-3 p-5" onSubmit={submit}>
        <h2 className="text-lg font-bold">Invite staff</h2>
        <div>
          <label className="label" htmlFor="st-name">
            Name
          </label>
          <input
            id="st-name"
            className="input"
            required
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </div>
        <div>
          <label className="label" htmlFor="st-email">
            Email
          </label>
          <input
            id="st-email"
            type="email"
            className="input"
            required
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
          />
        </div>
        <div>
          <label className="label" htmlFor="st-role">
            Role
          </label>
          <select
            id="st-role"
            className="input"
            value={form.role}
            onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as StaffRole }))}
          >
            <option value="moderator">Moderator</option>
            <option value="reader">Reader</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        {invite.error && <p className="text-sm text-red-600">{invite.error.message}</p>}
        <button className="btn-primary w-full" disabled={invite.isPending}>
          Create account
        </button>
        <p className="text-xs text-stone-500">
          You'll get a temporary password to pass on. They must change it at first sign-in.
        </p>
      </form>
      <Modal open={!!temp} onClose={() => setTemp(null)} title="Temporary password">
        <p className="mb-2 text-sm text-stone-500">
          Share this privately with {temp?.email}. It's shown only once.
        </p>
        <input
          className="input font-mono"
          readOnly
          value={temp?.password ?? ''}
          onFocus={(e) => e.target.select()}
        />
        <button
          className="btn-primary mt-3 w-full"
          onClick={() => void navigator.clipboard?.writeText(temp?.password ?? '')}
        >
          Copy
        </button>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

function FilterSettings() {
  const q = useQuery({
    queryKey: ['admin-filter'],
    queryFn: () => staffApi<{ terms: string[]; defaults: string[] }>('/api/admin/settings/filter'),
  });
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (terms: string[]) =>
      staffApi<{ terms: string[] }>('/api/admin/settings/filter', {
        method: 'PUT',
        body: { terms },
      }),
    onSuccess: (r) => setText(r.terms.join('\n')),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const value = text ?? q.data.terms.join('\n');
  const terms = value
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);

  return (
    <div className="max-w-2xl">
      <h1 className="mb-1 text-2xl font-bold">Language filter</h1>
      <p className="mb-4 text-sm text-stone-500">
        One word or phrase per line. Matching ignores case, accents and leetspeak (sh1t), and only
        matches whole words. Use <code>*</code> at the start or end to match variants (
        <code>bitch*</code>). Phone numbers, emails, links and @handles are always flagged. With
        moderation on, matches are only flagged for the moderator. With moderation off, matching
        questions are held back for review.
      </p>
      <textarea
        className="input min-h-[50vh] font-mono text-sm"
        value={value}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          className="btn-primary"
          onClick={() => save.mutate(terms)}
          disabled={save.isPending}
        >
          Save ({terms.length} terms)
        </button>
        <button
          className="btn-ghost"
          onClick={() =>
            confirm('Replace the list with the built-in defaults?') &&
            setText(q.data.defaults.join('\n'))
          }
        >
          Load defaults
        </button>
        {save.isSuccess && (
          <span className="text-sm text-emerald-600">
            Saved. Applies to new questions within 30 seconds.
          </span>
        )}
        {save.error && <span className="text-sm text-red-600">{save.error.message}</span>}
      </div>
    </div>
  );
}
