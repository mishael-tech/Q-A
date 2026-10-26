import { useEffect, useState } from 'react';
import { rooms, WS, type ScreenSnapshot, type SessionDTO } from '@askbox/shared';
import { api } from '../../lib/api';
import { getSocket, useRoom, useSocketConnected } from '../../lib/socket';
import { useBrand, useDocumentTitle, useWakeLock } from '../../lib/theme';
import { EventBadge } from '../../components/ui';

const RESYNC_MS = 60_000;
/** Safety net for very long nights: reload the page every 4 h, but only while idle. */
const RELOAD_AFTER_MS = 4 * 3600_000;

/**
 * `/{eventSlug}/screen` — read-only projector view. Deliberately avoids React Query and
 * keeps exactly one snapshot in state, so memory stays flat over a 6+ hour night.
 */
export default function Screen({ slug }: { slug: string }) {
  const [snap, setSnap] = useState<ScreenSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = useSocketConnected();
  useWakeLock(true);
  useBrand(snap?.event.primaryColor);
  useDocumentTitle(snap ? `${snap.event.name} · Screen` : 'Screen');

  const load = () =>
    api<ScreenSnapshot>(`/api/public/events/${encodeURIComponent(slug)}/screen`)
      .then((s) => {
        setSnap(s);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));

  useEffect(() => {
    void load();
    // Periodic resync covers anything missed while the venue network was flaky.
    const t = setInterval(() => void load(), connected ? RESYNC_MS : 10_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, connected]);

  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => {
      if (Date.now() - started > RELOAD_AFTER_MS && !document.querySelector('[data-current]'))
        location.reload();
    }, 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    getSocket();
  }, []);

  useRoom(
    snap ? rooms.eventScreen(snap.event.id) : null,
    {
      [WS.screenUpdate]: (s: ScreenSnapshot) => setSnap(s),
      [WS.sessionUpdate]: (_s: SessionDTO) => void load(),
    },
    () => void load(),
  );

  if (!snap) {
    return (
      <div className="flex h-dvh items-center justify-center bg-black text-2xl text-stone-400">
        {error ?? 'Loading…'}
      </div>
    );
  }

  const { event, session, current } = snap;
  const url = event.publicUrl.replace(/^https?:\/\//, '');
  const qr = `/api/public/events/${event.slug}/qr.svg`;

  return (
    <div className="relative flex h-dvh cursor-none flex-col overflow-hidden bg-stone-950 text-white">
      <div className="bg-brand absolute inset-x-0 top-0 h-2" />
      <header className="flex items-center gap-5 px-[4vw] pt-[3vh]">
        <EventBadge event={event} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[2.2vw] leading-tight font-black">{event.name}</p>
          {session && <p className="truncate text-[1.6vw] text-stone-400">{session.title}</p>}
        </div>
        {!connected && (
          <span className="h-3 w-3 animate-pulse rounded-full bg-amber-500" title="Reconnecting" />
        )}
      </header>

      {current ? (
        <main className="flex flex-1 items-center gap-[4vw] px-[4vw] pb-[4vh]" data-current>
          <div className="flex-1">
            <p className="text-brand mb-[2vh] text-[1.5vw] font-black tracking-[0.3em] uppercase">
              Now answering
            </p>
            <blockquote
              key={current.id}
              className="animate-fade-up text-[clamp(2rem,4.2vw,6rem)] leading-[1.15] font-bold break-words"
            >
              “{current.body}”
            </blockquote>
            {current.displayName !== 'Anonymous' && (
              <p className="mt-[2vh] text-[1.6vw] text-stone-400">— {current.displayName}</p>
            )}
          </div>
          <aside className="flex w-[18vw] shrink-0 flex-col items-center gap-3 text-center">
            <img src={qr} alt="" className="w-full rounded-2xl bg-white p-3" />
            <p className="text-[1.3vw] font-bold">Ask anonymously</p>
            <p className="text-[1.1vw] break-all text-stone-400">{url}</p>
          </aside>
        </main>
      ) : (
        <main className="flex flex-1 flex-col items-center justify-center gap-[3vh] pb-[4vh] text-center">
          <img src={qr} alt="" className="h-[52vh] w-[52vh] rounded-3xl bg-white p-5" />
          <p className="text-[4vw] leading-none font-black">Ask anonymously</p>
          <p className="text-[2.2vw] font-semibold text-stone-300">
            Scan or visit <span className="text-white">{url}</span>
          </p>
          <p className="text-[1.3vw] text-stone-500">
            We don't collect your name, number or IP address with your question.
          </p>
        </main>
      )}
    </div>
  );
}
