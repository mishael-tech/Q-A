import { useEffect, useRef, useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { WS } from '@askbox/shared';
import { getAccessToken } from './api';

let socket: Socket | null = null;

/**
 * Where the realtime connection goes. Empty (the default) = same origin, as behind Nginx.
 * On Vercel the HTTP API is proxied same-origin, but WebSockets can't be, so the socket
 * connects straight to the API host set in VITE_API_ORIGIN.
 */
const SOCKET_ORIGIN = import.meta.env.VITE_API_ORIGIN?.replace(/\/+$/, '') || undefined;

/** One shared Socket.IO connection per tab. Starts with long-polling, upgrades to WebSocket. */
export function getSocket(): Socket {
  if (!socket) {
    socket = io(SOCKET_ORIGIN, {
      path: '/socket.io',
      // Re-evaluated on every (re)connect, so staff pages pick up refreshed tokens.
      auth: (cb) => cb(getAccessToken() ? { token: getAccessToken() } : {}),
      reconnectionDelay: 1000,
      reconnectionDelayMax: 8000,
      timeout: 10_000,
    });
    socket.on('connect', notify);
    socket.on('disconnect', notify);
    socket.on('connect_error', notify);
  }
  return socket;
}

/** Reconnect so the server sees a new staff token (after sign-in). */
export function reconnectSocket() {
  if (!socket) return;
  socket.disconnect();
  socket.connect();
}

const listeners = new Set<() => void>();
function notify() {
  for (const l of listeners) l();
}

/** True while the realtime connection is up. When false, pages fall back to polling. */
export function useSocketConnected(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      getSocket();
      return () => listeners.delete(l);
    },
    () => !!socket?.connected,
    () => false,
  );
}

type Handlers = Record<string, (payload: never) => void>;

/**
 * Joins a room while mounted. Rejoins after every reconnect and calls `onResync` so the
 * page can refetch a fresh snapshot (the server is authoritative).
 */
export function useRoom(room: string | null, handlers: Handlers, onResync?: () => void) {
  const ref = useRef({ handlers, onResync });
  useEffect(() => {
    ref.current = { handlers, onResync };
  });

  useEffect(() => {
    if (!room) return;
    const s = getSocket();
    let first = true;
    const join = () => {
      s.emit(WS.join, { room }, () => undefined);
      if (!first) ref.current.onResync?.();
      first = false;
    };
    if (s.connected) join();
    s.on('connect', join);

    const bound = Object.keys(ref.current.handlers).map((event) => {
      const h = (payload: unknown) =>
        (ref.current.handlers[event] as ((p: unknown) => void) | undefined)?.(payload);
      s.on(event, h);
      return [event, h] as const;
    });

    return () => {
      s.off('connect', join);
      for (const [event, h] of bound) s.off(event, h);
      if (s.connected) s.emit(WS.leave, { room });
    };
    // Handler names are stable per call site; bodies are read through the ref.
  }, [room]);
}

/** Polling interval to use for snapshot queries: off while the socket is up. */
export function usePollingFallback(ms = 10_000): number | false {
  return useSocketConnected() ? false : ms;
}
