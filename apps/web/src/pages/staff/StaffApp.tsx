import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Redirect, Route, Switch, useLocation } from 'wouter';
import { AuthProvider, useAuth } from '../../lib/auth';
import { api, getAccessToken } from '../../lib/api';
import { FullPageSpinner, ThemeToggle } from '../../components/ui';

const Dashboard = lazy(() => import('./Dashboard'));
const Moderator = lazy(() => import('./Moderator'));
const StaffReader = lazy(() =>
  import('../reader/Reader').then((m) => ({ default: m.StaffReader })),
);
const AdminApp = lazy(() => import('../admin/AdminApp'));

/** Everything behind staff login: /staff/* and /admin/*. Loaded lazily, never on audience pages. */
export default function StaffApp() {
  return (
    <AuthProvider>
      <Gate>
        <Suspense fallback={<FullPageSpinner />}>
          <Switch>
            <Route path="/staff">
              {() => (
                <Shell>
                  <Dashboard />
                </Shell>
              )}
            </Route>
            <Route path="/staff/account">
              {() => (
                <Shell>
                  <Account />
                </Shell>
              )}
            </Route>
            <Route path="/staff/sessions/:id">{(p) => <Moderator sessionId={p.id} />}</Route>
            <Route path="/staff/sessions/:id/read">{(p) => <StaffReader sessionId={p.id} />}</Route>
            <Route path="/admin">
              {() => (
                <Shell>
                  <AdminApp />
                </Shell>
              )}
            </Route>
            <Route path="/admin/*">
              {() => (
                <Shell>
                  <AdminApp />
                </Shell>
              )}
            </Route>
            <Route>
              <Redirect to="/staff" />
            </Route>
          </Switch>
        </Suspense>
      </Gate>
    </AuthProvider>
  );
}

function Gate({ children }: { children: ReactNode }) {
  const { status, user } = useAuth();
  const [location] = useLocation();
  if (status === 'loading') return <FullPageSpinner label="Checking sign-in…" />;
  if (status === 'anon') return <Login />;
  if (user?.mustChangePassword && location !== '/staff/account')
    return <Redirect to="/staff/account" />;
  if (location.startsWith('/admin') && user?.role !== 'admin') return <Redirect to="/staff" />;
  return <>{children}</>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const nav = [
    { href: '/staff', label: 'Sessions' },
    ...(user?.role === 'admin'
      ? [
          { href: '/admin', label: 'Events' },
          { href: '/admin/staff', label: 'Staff' },
          { href: '/admin/settings', label: 'Filter' },
        ]
      : []),
  ];
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-stone-200 bg-white/90 backdrop-blur dark:border-stone-800 dark:bg-stone-900/90">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-2">
          <Link href="/staff" className="mr-2 flex items-center gap-2 font-black">
            <img src="/favicon.svg" alt="" className="h-7 w-7" /> AskBox
          </Link>
          <nav className="flex flex-1 gap-1 overflow-x-auto text-sm">
            {nav.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className={`rounded-lg px-3 py-2 font-medium whitespace-nowrap ${
                  location === n.href
                    ? 'bg-stone-200 dark:bg-stone-800'
                    : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800'
                }`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <ThemeToggle />
          <Link
            href="/staff/account"
            className="hidden text-sm text-stone-600 sm:block dark:text-stone-300"
          >
            {user?.name}
          </Link>
          <button className="btn-ghost min-h-9 px-3" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}

function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <div className="flex items-center gap-2 text-xl font-black">
          <img src="/favicon.svg" alt="" className="h-8 w-8" /> AskBox staff
        </div>
        <div>
          <label className="label" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            className="input"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="pw">
            Password
          </label>
          <input
            id="pw"
            type="password"
            className="input"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        {error && (
          <p className="text-sm font-medium text-red-600" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <p className="text-xs text-stone-500">
          Guest readers don't need an account. Ask the moderator for the reader link.
        </p>
      </form>
    </div>
  );
}

function Account() {
  const { user, setUser } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/api/auth/change-password', {
        auth: 'staff',
        body: { currentPassword: current, newPassword: next },
      });
      setMsg({ ok: true, text: 'Password changed.' });
      setCurrent('');
      setNext('');
      if (user && getAccessToken()) setUser({ ...user, mustChangePassword: false });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed' });
    }
  }

  return (
    <div className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-bold">Your account</h1>
      <p className="mb-4 text-sm text-stone-500">
        {user?.name} · {user?.email} · {user?.role}
      </p>
      {user?.mustChangePassword && (
        <p className="mb-4 rounded-xl bg-amber-100 p-3 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
          You're using a temporary password. Choose a new one to continue.
        </p>
      )}
      <form onSubmit={submit} className="card space-y-4 p-5">
        <div>
          <label className="label" htmlFor="cur">
            Current password
          </label>
          <input
            id="cur"
            type="password"
            className="input"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="new">
            New password (10+ characters)
          </label>
          <input
            id="new"
            type="password"
            className="input"
            autoComplete="new-password"
            minLength={10}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
          />
        </div>
        {msg && (
          <p className={`text-sm font-medium ${msg.ok ? 'text-emerald-600' : 'text-red-600'}`}>
            {msg.text}
          </p>
        )}
        <button className="btn-primary">Change password</button>
      </form>
    </div>
  );
}
