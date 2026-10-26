import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { Writable } from 'node:stream';
import { rooms, WS } from '@askbox/shared';
import {
  audience,
  createTestApp,
  login,
  newDeviceToken,
  sessionIds,
  submit,
  type TestApp,
} from './helpers';

let t: TestApp;
let url: string;
let admin: Record<string, string>;
let sessionId: string;
const logs: string[] = [];
const sockets: Socket[] = [];

beforeAll(async () => {
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  t = await createTestApp({ listen: true, logStream });
  const addr = t.app.server.address();
  url = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
  admin = await login(t.app);
  sessionId = (await sessionIds(t))[0]!.id;
  await t.app.inject({
    method: 'POST',
    url: `/api/staff/sessions/${sessionId}/go-live`,
    headers: admin,
  });
});

afterAll(async () => {
  for (const s of sockets) s.close();
  await t.close();
});

async function client(auth?: { token: string }): Promise<Socket> {
  const s = connect(url, { path: '/socket.io', transports: ['websocket'], auth, forceNew: true });
  sockets.push(s);
  await new Promise<void>((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });
  return s;
}

function join(s: Socket, room: string) {
  return s.emitWithAck(WS.join, { room }) as Promise<{ ok: boolean; error?: string }>;
}

function next<T>(s: Socket, event: string, match: (p: T) => boolean = () => true, ms = 1000) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms}ms`)), ms);
    const h = (p: T) => {
      if (!match(p)) return;
      clearTimeout(timer);
      s.off(event, h);
      resolve(p);
    };
    s.on(event, h);
  });
}

describe('realtime', () => {
  it('only staff can join the staff room', async () => {
    const anon = await client();
    expect(await join(anon, rooms.sessionStaff(sessionId))).toEqual({
      ok: false,
      error: 'forbidden',
    });
    expect((await join(anon, rooms.sessionPublic(sessionId))).ok).toBe(true);
    expect((await join(anon, 'session:not-a-room')).ok).toBe(false);
    const staff = await client({ token: admin.authorization!.slice(7) });
    expect((await join(staff, rooms.sessionStaff(sessionId))).ok).toBe(true);
  });

  it('pushes pending questions to staff only, and approved ones to the public in < 1s', async () => {
    const pub = await client();
    const staff = await client({ token: admin.authorization!.slice(7) });
    await join(pub, rooms.sessionPublic(sessionId));
    await join(staff, rooms.sessionStaff(sessionId));

    const leaked: unknown[] = [];
    pub.on(WS.questionUpsert, (p: { status: string }) => {
      if (p.status === 'pending') leaked.push(p);
    });

    const staffGot = next<{ id: string; status: string }>(staff, WS.questionUpsert);
    const qid = (await submit(t.app, sessionId, newDeviceToken(), 'Realtime question body')).json()
      .id;
    expect((await staffGot).id).toBe(qid);

    const started = Date.now();
    const pubGot = next<{ id: string; status: string; body: string }>(
      pub,
      WS.questionUpsert,
      (p) => p.id === qid,
    );
    await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/status`,
      headers: admin,
      payload: { status: 'approved' },
    });
    const got = await pubGot;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(got).toMatchObject({ id: qid, status: 'approved', body: 'Realtime question body' });
    expect(got).not.toHaveProperty('originalBody');
    expect(got).not.toHaveProperty('flags');
    expect(leaked).toEqual([]);

    // Un-approving sends a removal to the public room.
    const removed = next<{ id: string }>(pub, WS.questionRemove);
    await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/status`,
      headers: admin,
      payload: { status: 'pending' },
    });
    expect((await removed).id).toBe(qid);
  });

  it('debounces upvote broadcasts', async () => {
    const pub = await client();
    await join(pub, rooms.sessionPublic(sessionId));
    const qid = (await submit(t.app, sessionId, newDeviceToken(), 'Vote on me please')).json().id;
    await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/status`,
      headers: admin,
      payload: { status: 'approved' },
    });

    const updates: { upvoteCount: number }[] = [];
    pub.on(
      WS.questionVotes,
      (p: { id: string; upvoteCount: number }) => p.id === qid && updates.push(p),
    );
    await Promise.all(
      Array.from({ length: 10 }, () =>
        t.app.inject({
          method: 'POST',
          url: `/api/public/questions/${qid}/upvote`,
          headers: audience(newDeviceToken()),
          payload: { upvoted: true },
        }),
      ),
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(updates.length).toBeGreaterThanOrEqual(1);
    expect(updates.length).toBeLessThan(10);
    expect(updates.at(-1)?.upvoteCount).toBe(10);
  });

  it('notifies the projector when a question is being answered', async () => {
    const screen = await client();
    await join(screen, rooms.eventScreen(t.eventId));
    const qid = (await submit(t.app, sessionId, newDeviceToken(), 'Projector question')).json().id;
    await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/status`,
      headers: admin,
      payload: { status: 'approved' },
    });
    const upd = next<{ current: { id: string } | null }>(
      screen,
      WS.screenUpdate,
      (p) => p.current?.id === qid,
    );
    await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/status`,
      headers: admin,
      payload: { status: 'answering' },
    });
    expect((await upd).current?.id).toBe(qid);
  });

  it('never writes question text, tokens or IPs to the logs', async () => {
    const token = newDeviceToken();
    // Behind the proxy the client IP arrives in X-Forwarded-For; it must not be logged.
    await submit(
      t.app,
      sessionId,
      token,
      'SECRET-LOG-CANARY question text',
      {},
      { 'x-forwarded-for': '198.51.100.23' },
    );
    const all = logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain('SECRET-LOG-CANARY');
    expect(all).not.toContain(token);
    expect(all).not.toContain('198.51.100.23');
    expect(all).not.toMatch(/remoteAddress|user-agent/i);
  });
});

describe('restart', () => {
  it('keeps every question across a server restart', async () => {
    const qid = (await submit(t.app, sessionId, newDeviceToken(), 'Survive the restart')).json().id;
    await t.close(true);
    t = await createTestApp({ pg: t.pg });
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/staff/sessions/${sessionId}`,
      headers: await login(t.app),
    });
    expect(res.json().questions.map((q: { id: string }) => q.id)).toContain(qid);
  });
});
