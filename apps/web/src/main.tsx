import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Route, Switch } from 'wouter';
import './index.css';
import { FullPageSpinner, ThemeToggle } from './components/ui';
import EventEntry from './pages/audience/EventEntry';
import SessionPage from './pages/audience/SessionPage';

// Staff, reader and projector code is split out so audience phones never download it.
const StaffApp = lazy(() => import('./pages/staff/StaffApp'));
const GuestReader = lazy(() => import('./pages/reader/Reader'));
const Screen = lazy(() => import('./pages/screen/Screen'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Don't retry 4xx (not found, forbidden…); do retry network errors and 5xx.
      retry: (count, err) => {
        const status = (err as unknown as { status?: number }).status ?? 0;
        return count < 3 && (status === 0 || status >= 500);
      },
      retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
      staleTime: 5_000,
      refetchOnWindowFocus: true,
    },
  },
});

function Home() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <ThemeToggle className="absolute top-3 right-3" />
      <img src="/favicon.svg" alt="" className="h-16 w-16" />
      <h1 className="text-3xl font-black">AskBox</h1>
      <p className="max-w-sm text-stone-500">
        Anonymous live Q&amp;A. Scan the QR code at your table to ask the speakers a question.
      </p>
      <Link href="/staff" className="text-sm text-stone-500 underline">
        Staff sign in
      </Link>
    </div>
  );
}

function App() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/staff" component={StaffApp} />
        <Route path="/staff/*" component={StaffApp} />
        <Route path="/admin" component={StaffApp} />
        <Route path="/admin/*" component={StaffApp} />
        <Route path="/read" component={GuestReader} />
        <Route path="/:slug/screen">{(p) => <Screen slug={p.slug} />}</Route>
        <Route path="/:slug/s/:sessionSlug">
          {(p) => <SessionPage slug={p.slug} sessionSlug={p.sessionSlug} />}
        </Route>
        <Route path="/:slug">{(p) => <EventEntry slug={p.slug} />}</Route>
        <Route>
          <div className="p-10 text-center">Page not found.</div>
        </Route>
      </Switch>
    </Suspense>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
