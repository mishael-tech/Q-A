import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { WS } from '@askbox/shared';
import type { TokenService, StaffClaims } from '../lib/auth';

const ROOM_RE = /^(session|event):([0-9a-f-]{36}):(public|staff|screen)$/;

interface SocketData {
  staff: StaffClaims | null;
}

export interface RealtimeOptions {
  tokens: TokenService;
  /** How long to coalesce upvote changes before broadcasting a question's count. */
  voteDebounceMs?: number;
  /** Reads the current count for a question when a debounced vote broadcast fires. */
  readVotes: (questionId: string) => Promise<{ sessionId: string; upvoteCount: number } | null>;
  onError?: (err: unknown) => void;
  /**
   * Browser origins allowed to connect. Empty = same-origin deployment (no CORS, no check).
   * When set, the public origin must be included too.
   */
  allowedOrigins?: string[];
}

/**
 * Socket.IO wrapper. The server is authoritative: clients only join rooms and listen;
 * all writes go through the HTTP API. On reconnect clients refetch a snapshot.
 *
 * Rooms:
 *  - session:{id}:public  approved / answering / answered questions only (never pending)
 *  - session:{id}:staff   everything, staff (admin/moderator) only
 *  - event:{id}:public    session open/close changes, used by the audience entry page
 *  - event:{id}:screen    projector updates
 */
export class Realtime {
  io: Server | null = null;
  private voteTimers = new Map<string, NodeJS.Timeout>();

  constructor(private opts: RealtimeOptions) {}

  attach(httpServer: HttpServer, redis?: { pub: Redis; sub: Redis }) {
    const allowed = new Set(this.opts.allowedOrigins ?? []);
    const io = new Server<
      Record<string, never>,
      Record<string, never>,
      Record<string, never>,
      SocketData
    >(httpServer, {
      path: '/socket.io',
      serveClient: false,
      // Same-origin by default (Nginx / Vite proxy). When the web app lives on another host
      // (Vercel), only the listed origins may connect. No cookies are used on this channel.
      ...(allowed.size
        ? {
            cors: { origin: [...allowed], methods: ['GET', 'POST'], credentials: false },
            allowRequest: (req, cb) => {
              const origin = req.headers.origin;
              // Non-browser clients (load tests, health probes) send no Origin header.
              cb(null, !origin || allowed.has(origin));
            },
          }
        : { cors: undefined }),
      pingInterval: 20_000,
      pingTimeout: 20_000,
      maxHttpBufferSize: 4096,
    });
    if (redis) io.adapter(createAdapter(redis.pub, redis.sub));

    io.use(async (socket, next) => {
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      socket.data.staff = typeof token === 'string' ? await this.opts.tokens.verify(token) : null;
      next();
    });

    io.on('connection', (socket) => this.onConnection(socket));
    this.io = io as unknown as Server;
  }

  private onConnection(
    socket: Socket<Record<string, never>, Record<string, never>, Record<string, never>, SocketData>,
  ) {
    socket.on(
      WS.join as never,
      ((payload: unknown, ack?: (r: { ok: boolean; error?: string }) => void) => {
        const room =
          typeof payload === 'object' && payload ? (payload as { room?: unknown }).room : undefined;
        const reply = typeof ack === 'function' ? ack : () => undefined;
        if (typeof room !== 'string') return reply({ ok: false, error: 'bad_room' });
        const m = ROOM_RE.exec(room);
        if (!m) return reply({ ok: false, error: 'bad_room' });
        const [, kind, , audience] = m;
        if (audience === 'staff') {
          const staff = socket.data.staff;
          if (
            kind !== 'session' ||
            !staff ||
            (staff.role !== 'admin' && staff.role !== 'moderator')
          ) {
            return reply({ ok: false, error: 'forbidden' });
          }
        }
        if (kind === 'session' && audience === 'screen')
          return reply({ ok: false, error: 'bad_room' });
        if (socket.rooms.size > 12) return reply({ ok: false, error: 'too_many_rooms' });
        void socket.join(room);
        reply({ ok: true });
      }) as never,
    );

    socket.on(
      WS.leave as never,
      ((payload: unknown) => {
        const room =
          typeof payload === 'object' && payload ? (payload as { room?: unknown }).room : undefined;
        if (typeof room === 'string') void socket.leave(room);
      }) as never,
    );
  }

  emit(rooms: string | string[], event: string, payload: unknown) {
    this.io?.to(rooms).emit(event, payload);
  }

  /** Coalesces upvote broadcasts: at most one per question per debounce window. */
  scheduleVotes(questionId: string, rooms: string[]) {
    if (this.voteTimers.has(questionId)) return;
    const timer = setTimeout(() => {
      this.voteTimers.delete(questionId);
      this.opts
        .readVotes(questionId)
        .then((v) => {
          if (v) this.emit(rooms, WS.questionVotes, { id: questionId, ...v });
        })
        .catch((err) => this.opts.onError?.(err));
    }, this.opts.voteDebounceMs ?? 1000);
    timer.unref();
    this.voteTimers.set(questionId, timer);
  }

  async close() {
    for (const t of this.voteTimers.values()) clearTimeout(t);
    this.voteTimers.clear();
    if (this.io) {
      // Don't call io.close(): it also closes the HTTP server, which Fastify owns.
      this.io.disconnectSockets(true);
      this.io.engine.close();
      this.io = null;
    }
  }
}
