import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import * as schema from '../src/db/schema';
import type { MyQuestionDTO, PublicQuestionDTO, StaffQuestionDTO } from '@askbox/shared';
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
let admin: Record<string, string>;
let s1: string;
let s2: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await login(t.app);
  [s1, s2] = (await sessionIds(t)).map((s) => s.id) as [string, string];
});
afterAll(() => t.close());

async function goLive(sessionId: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: `/api/staff/sessions/${sessionId}/go-live`,
    headers: admin,
  });
  expect(res.statusCode).toBe(200);
}
async function setStatus(id: string, status: string) {
  return t.app.inject({
    method: 'POST',
    url: `/api/staff/questions/${id}/status`,
    headers: admin,
    payload: { status },
  });
}
async function publicFeed(sessionId: string) {
  const res = await t.app.inject({ method: 'GET', url: `/api/public/sessions/${sessionId}` });
  return res.json<{ questions: PublicQuestionDTO[] }>().questions;
}
async function staffList(sessionId: string) {
  const res = await t.app.inject({
    method: 'GET',
    url: `/api/staff/sessions/${sessionId}`,
    headers: admin,
  });
  return res.json<{ questions: StaffQuestionDTO[] }>().questions;
}
async function mine(sessionId: string, token: string) {
  const res = await t.app.inject({
    method: 'GET',
    url: `/api/public/sessions/${sessionId}/mine`,
    headers: audience(token),
  });
  return res.json<{ questions: MyQuestionDTO[]; upvotedIds: string[] }>();
}

describe('submit flow', () => {
  it('rejects questions while the session is not open', async () => {
    const res = await submit(t.app, s1, newDeviceToken(), 'Is anyone there?');
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('session_closed');
  });

  it('accepts a question once the session is live and keeps it out of the public feed', async () => {
    await goLive(s1);
    const token = newDeviceToken();
    const res = await submit(t.app, s1, token, 'How do we talk about debt before marriage?');
    expect(res.statusCode).toBe(201);
    const q = res.json<MyQuestionDTO>();
    expect(q.status).toBe('pending');

    expect((await publicFeed(s1)).find((x) => x.id === q.id)).toBeUndefined();
    expect((await staffList(s1)).find((x) => x.id === q.id)?.status).toBe('pending');
    expect((await mine(s1, token)).questions.map((x) => x.id)).toEqual([q.id]);
    // Another device does not see it as theirs.
    expect((await mine(s1, newDeviceToken())).questions).toEqual([]);
  });

  it('is idempotent for offline retries with the same clientRef', async () => {
    const token = newDeviceToken();
    const clientRef = randomUUID();
    const a = await submit(t.app, s1, token, 'Retry me please', { clientRef });
    const b = await submit(t.app, s1, token, 'Retry me please', { clientRef });
    expect(a.statusCode).toBe(201);
    expect(b.json().id).toBe(a.json().id);
    expect((await mine(s1, token)).questions).toHaveLength(1);
  });

  it('enforces the session length limit and validates input', async () => {
    const token = newDeviceToken();
    expect((await submit(t.app, s1, token, 'x'.repeat(301))).statusCode).toBe(400);
    expect((await submit(t.app, s1, token, 'hi')).statusCode).toBe(400);
    const noToken = await t.app.inject({
      method: 'POST',
      url: `/api/public/sessions/${s1}/questions`,
      payload: { body: 'No token here', clientRef: randomUUID() },
    });
    expect(noToken.statusCode).toBe(400);
  });

  it('silently drops honeypot submissions', async () => {
    const before = (await staffList(s1)).length;
    const res = await submit(t.app, s1, newDeviceToken(), 'Buy cheap watches', {
      website: 'http://spam',
    });
    expect(res.statusCode).toBe(201);
    expect(await staffList(s1)).toHaveLength(before);
  });

  it('rate-limits a device to 5 submissions per minute', async () => {
    const token = newDeviceToken();
    const codes = [];
    for (let i = 0; i < 6; i++)
      codes.push((await submit(t.app, s1, token, `Question number ${i}`)).statusCode);
    expect(codes.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(codes[5]).toBe(429);
  });

  it('flags contact details and profanity for moderators', async () => {
    const res = await submit(t.app, s1, newDeviceToken(), 'Call me on 08031234567 you mumu');
    const q = (await staffList(s1)).find((x) => x.id === res.json().id)!;
    expect(q.flags).toEqual(expect.arrayContaining(['phone', 'profanity']));
    expect(q.status).toBe('pending');
  });
});

describe('moderate flow', () => {
  let token: string;
  let qid: string;

  beforeEach(async () => {
    token = newDeviceToken();
    qid = (await submit(t.app, s1, token, 'Should we have a joint account?')).json().id;
  });

  it('approves and publishes, and the asker sees the new status', async () => {
    expect((await setStatus(qid, 'approved')).statusCode).toBe(200);
    expect((await publicFeed(s1)).find((x) => x.id === qid)?.body).toBe(
      'Should we have a joint account?',
    );
    expect((await mine(s1, token)).questions[0]?.status).toBe('approved');
  });

  it('rejects without telling the public', async () => {
    await setStatus(qid, 'rejected');
    expect((await publicFeed(s1)).find((x) => x.id === qid)).toBeUndefined();
    expect((await mine(s1, token)).questions[0]?.status).toBe('rejected');
  });

  it('blocks invalid transitions', async () => {
    const res = await setStatus(qid, 'answering');
    expect(res.statusCode).toBe(409);
  });

  it('edits publicly but keeps the original for staff', async () => {
    await setStatus(qid, 'approved');
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/questions/${qid}`,
      headers: admin,
      payload: { editedBody: 'Should we have a joint bank account?' },
    });
    expect((await publicFeed(s1)).find((x) => x.id === qid)?.body).toBe(
      'Should we have a joint bank account?',
    );
    const staff = (await staffList(s1)).find((x) => x.id === qid)!;
    expect(staff.originalBody).toBe('Should we have a joint account?');
    expect(staff.editedBody).toBe('Should we have a joint bank account?');
  });

  it('bulk approves only questions that can be approved', async () => {
    const other = (await submit(t.app, s1, newDeviceToken(), 'What about prenups?')).json().id;
    await setStatus(qid, 'approved');
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/staff/sessions/${s1}/bulk`,
      headers: admin,
      payload: { ids: [qid, other], status: 'approved' },
    });
    expect(res.json()).toEqual({ updated: 1, skipped: 1 });
  });

  it('merges duplicates, combining upvotes and hiding the source', async () => {
    const dupToken = newDeviceToken();
    const dup = (await submit(t.app, s1, dupToken, 'Joint account: yes or no?')).json().id;
    await setStatus(qid, 'approved');
    await setStatus(dup, 'approved');
    const voters = [newDeviceToken(), newDeviceToken(), newDeviceToken()];
    const vote = (id: string, v: string) =>
      t.app.inject({
        method: 'POST',
        url: `/api/public/questions/${id}/upvote`,
        headers: audience(v),
        payload: { upvoted: true },
      });
    await vote(qid, voters[0]!);
    await vote(dup, voters[0]!); // same person voted both: counts once after merge
    await vote(dup, voters[1]!);
    await vote(dup, voters[2]!);

    const res = await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${dup}/merge`,
      headers: admin,
      payload: { targetId: qid },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().upvoteCount).toBe(3);
    const feed = await publicFeed(s1);
    expect(feed.find((x) => x.id === dup)).toBeUndefined();
    expect(feed.find((x) => x.id === qid)?.upvoteCount).toBe(3);
    // The duplicate's asker sees the target's status, not "rejected".
    expect((await mine(s1, dupToken)).questions[0]?.status).toBe('approved');
  });

  it('pins a question', async () => {
    await setStatus(qid, 'approved');
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/staff/questions/${qid}/pin`,
      headers: admin,
      payload: { pinned: true },
    });
    expect(res.json().pinned).toBe(true);
    expect((await publicFeed(s1)).find((x) => x.id === qid)?.pinned).toBe(true);
  });

  it('records an audit trail of staff actions', async () => {
    await setStatus(qid, 'approved');
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/admin/sessions/${s1}/audit`,
      headers: admin,
    });
    const entry = res
      .json<{ action: string; questionId: string; actor: string }[]>()
      .find((a) => a.questionId === qid);
    expect(entry).toMatchObject({ action: 'status:approved', actor: 'Organizer' });
  });
});

describe('upvotes', () => {
  it('are idempotent per device and can be removed', async () => {
    const qid = (
      await submit(t.app, s1, newDeviceToken(), 'Is a side hustle cheating on your 9-5?')
    ).json().id;
    await setStatus(qid, 'approved');
    const voter = newDeviceToken();
    const up = (v: boolean) =>
      t.app.inject({
        method: 'POST',
        url: `/api/public/questions/${qid}/upvote`,
        headers: audience(voter),
        payload: { upvoted: v },
      });
    expect((await up(true)).json()).toEqual({ upvoted: true, upvoteCount: 1 });
    expect((await up(true)).json()).toEqual({ upvoted: true, upvoteCount: 1 });
    expect((await mine(s1, voter)).upvotedIds).toContain(qid);
    expect((await up(false)).json()).toEqual({ upvoted: false, upvoteCount: 0 });
  });

  it('cannot upvote pending questions', async () => {
    const qid = (await submit(t.app, s1, newDeviceToken(), 'Pending question here')).json().id;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/public/questions/${qid}/upvote`,
      headers: audience(newDeviceToken()),
      payload: { upvoted: true },
    });
    expect(res.statusCode).toBe(404);
  });

  it('respects upvotes being turned off', async () => {
    const qid = (await submit(t.app, s1, newDeviceToken(), 'Upvote-less question')).json().id;
    await setStatus(qid, 'approved');
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
      payload: { upvotesEnabled: false },
    });
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/public/questions/${qid}/upvote`,
      headers: audience(newDeviceToken()),
      payload: { upvoted: true },
    });
    expect(res.statusCode).toBe(409);
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
      payload: { upvotesEnabled: true },
    });
  });
});

describe('read flow', () => {
  it('works through a secret reader link with no account', async () => {
    const a = (await submit(t.app, s1, newDeviceToken(), 'Reader question A')).json().id;
    const b = (await submit(t.app, s1, newDeviceToken(), 'Reader question B')).json().id;
    const pending = (await submit(t.app, s1, newDeviceToken(), 'Still pending')).json().id;
    await setStatus(a, 'approved');
    await setStatus(b, 'approved');

    const link = await t.app.inject({
      method: 'POST',
      url: `/api/staff/sessions/${s1}/reader-link`,
      headers: admin,
    });
    const token = link.json<{ url: string }>().url.split('#')[1]!;
    const rh = { 'x-reader-token': token };

    const who = await t.app.inject({ method: 'GET', url: '/api/reader/whoami', headers: rh });
    expect(who.json()).toEqual({ sessionId: s1 });

    const view = await t.app.inject({
      method: 'GET',
      url: `/api/reader/sessions/${s1}`,
      headers: rh,
    });
    const ids = view.json<{ questions: PublicQuestionDTO[] }>().questions.map((q) => q.id);
    expect(ids).toEqual(expect.arrayContaining([a, b]));
    expect(ids).not.toContain(pending);

    const act = (qid: string, action: string) =>
      t.app.inject({
        method: 'POST',
        url: `/api/reader/sessions/${s1}/questions/${qid}/${action}`,
        headers: rh,
      });

    expect((await act(a, 'answering')).json()).toEqual({ id: a, status: 'answering' });
    let screen = await t.app.inject({
      method: 'GET',
      url: '/api/public/events/love-and-money-2026/screen',
    });
    expect(screen.json().current.id).toBe(a);

    // Starting B finishes A automatically.
    await act(b, 'answering');
    const feed = await publicFeed(s1);
    expect(feed.find((q) => q.id === a)?.status).toBe('answered');
    expect(feed.find((q) => q.id === b)?.status).toBe('answering');

    // Skip puts B back in the queue, marked as skipped.
    expect((await act(b, 'skip')).json().status).toBe('approved');
    expect((await publicFeed(s1)).find((q) => q.id === b)?.skippedAt).not.toBeNull();
    screen = await t.app.inject({
      method: 'GET',
      url: '/api/public/events/love-and-money-2026/screen',
    });
    expect(screen.json().current).toBeNull();

    // Readers can't touch pending questions or other sessions.
    expect((await act(pending, 'answering')).statusCode).toBe(409);
    const otherSession = await t.app.inject({
      method: 'GET',
      url: `/api/reader/sessions/${s2}`,
      headers: rh,
    });
    expect(otherSession.statusCode).toBe(403);

    // Revoking kills the link.
    await t.app.inject({
      method: 'DELETE',
      url: `/api/staff/sessions/${s1}/reader-link`,
      headers: admin,
    });
    expect(
      (await t.app.inject({ method: 'GET', url: `/api/reader/sessions/${s1}`, headers: rh }))
        .statusCode,
    ).toBe(401);
  });
});

describe('sessions', () => {
  it('closing a session blocks submissions immediately; go-live switches the event QR target', async () => {
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
      payload: { status: 'closed' },
    });
    expect((await submit(t.app, s1, newDeviceToken(), 'Too late?')).statusCode).toBe(409);

    await goLive(s2);
    const ev = await t.app.inject({ method: 'GET', url: '/api/public/events/love-and-money-2026' });
    const open = ev
      .json<{ sessions: { id: string; status: string }[] }>()
      .sessions.filter((s) => s.status === 'open');
    expect(open.map((s) => s.id)).toEqual([s2]);
    expect(
      (await submit(t.app, s2, newDeviceToken(), 'Now we are in session two')).statusCode,
    ).toBe(201);
    await goLive(s1);
  });

  it('without moderation, clean questions go live and flagged ones are held', async () => {
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
      payload: { moderationEnabled: false },
    });
    const ok = (
      await submit(t.app, s1, newDeviceToken(), 'How much should a wedding cost?')
    ).json();
    const held = (await submit(t.app, s1, newDeviceToken(), 'This advice is shit')).json();
    expect(ok.status).toBe('approved');
    expect(held.status).toBe('pending');
    expect((await publicFeed(s1)).map((q) => q.id)).toContain(ok.id);
    await t.app.inject({
      method: 'PATCH',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
      payload: { moderationEnabled: true },
    });
  });
});

describe('auth & roles', () => {
  it('rejects bad passwords and unauthenticated staff calls', async () => {
    const bad = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'admin@test.local', password: 'nope' },
    });
    expect(bad.statusCode).toBe(401);
    expect(
      (await t.app.inject({ method: 'GET', url: `/api/staff/sessions/${s1}` })).statusCode,
    ).toBe(401);
  });

  it('refresh needs the CSRF header', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'admin@test.local', password: 'correct-horse-battery' },
    });
    const cookies = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
    const noCsrf = await t.app.inject({ method: 'POST', url: '/api/auth/refresh', cookies });
    expect(noCsrf.statusCode).toBe(403);
    const ok = await t.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies,
      headers: { 'x-csrf-token': cookies.askbox_csrf! },
    });
    expect(ok.statusCode).toBe(200);
    // The old refresh token was rotated out.
    const replay = await t.app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies,
      headers: { 'x-csrf-token': cookies.askbox_csrf! },
    });
    expect(replay.statusCode).toBe(401);
  });

  it('invited moderators can moderate but not administer', async () => {
    const inv = await t.app.inject({
      method: 'POST',
      url: '/api/admin/staff',
      headers: admin,
      payload: { name: 'Mod', email: 'mod@test.local', role: 'moderator' },
    });
    expect(inv.statusCode).toBe(201);
    const mod = await login(t.app, 'mod@test.local', inv.json().temporaryPassword);
    expect(
      (await t.app.inject({ method: 'GET', url: `/api/staff/sessions/${s1}`, headers: mod }))
        .statusCode,
    ).toBe(200);
    expect(
      (await t.app.inject({ method: 'GET', url: '/api/admin/staff', headers: mod })).statusCode,
    ).toBe(403);
  });
});

describe('admin', () => {
  it('creates events and sessions and reorders them', async () => {
    const ev = await t.app.inject({
      method: 'POST',
      url: '/api/admin/events',
      headers: admin,
      payload: { name: 'Test Night', slug: 'test-night', date: '2027-02-14' },
    });
    expect(ev.statusCode).toBe(201);
    const id = ev.json().id;
    const mk = (slug: string) =>
      t.app.inject({
        method: 'POST',
        url: `/api/admin/events/${id}/sessions`,
        headers: admin,
        payload: { title: slug, slug },
      });
    const a = (await mk('one')).json().id;
    const b = (await mk('two')).json().id;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/admin/events/${id}/sessions/reorder`,
      headers: admin,
      payload: { sessionIds: [b, a] },
    });
    expect(res.json().map((s: { slug: string }) => s.slug)).toEqual(['two', 'one']);
    const dup = await t.app.inject({
      method: 'POST',
      url: '/api/admin/events',
      headers: admin,
      payload: { name: 'Dup', slug: 'test-night', date: '2027-02-14' },
    });
    expect(dup.statusCode).toBe(409);
  });

  it('edits a session and deletes it with its questions (but never while open)', async () => {
    const ev = await t.app.inject({
      method: 'POST',
      url: '/api/admin/events',
      headers: admin,
      payload: { name: 'Edit Night', slug: 'edit-night', date: '2027-03-01' },
    });
    const eventId = ev.json().id;
    const mk = (slug: string) =>
      t.app.inject({
        method: 'POST',
        url: `/api/admin/events/${eventId}/sessions`,
        headers: admin,
        payload: { title: slug, slug },
      });
    const a = (await mk('first')).json().id;
    await mk('second');

    const edit = await t.app.inject({
      method: 'PATCH',
      url: `/api/admin/sessions/${a}`,
      headers: admin,
      payload: { title: 'Renamed talk', slug: 'renamed', speakers: 'Ada & Tunde' },
    });
    expect(edit.statusCode).toBe(200);
    expect(edit.json()).toMatchObject({ title: 'Renamed talk', slug: 'renamed' });
    const dupSlug = await t.app.inject({
      method: 'PATCH',
      url: `/api/admin/sessions/${a}`,
      headers: admin,
      payload: { slug: 'second' },
    });
    expect(dupSlug.statusCode).toBe(409);

    await t.app.inject({
      method: 'PATCH',
      url: `/api/admin/events/${eventId}`,
      headers: admin,
      payload: { status: 'live' },
    });
    await goLive(a);
    const qid = (await submit(t.app, a, newDeviceToken(), 'Will this be deleted?')).json().id;
    const del = () =>
      t.app.inject({ method: 'DELETE', url: `/api/admin/sessions/${a}`, headers: admin });
    expect((await del()).statusCode).toBe(409);

    await t.app.inject({
      method: 'PATCH',
      url: `/api/admin/sessions/${a}`,
      headers: admin,
      payload: { status: 'closed' },
    });
    const ok = await del();
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true, deletedQuestions: 1 });
    expect((await del()).statusCode).toBe(404);
    const [left] = await t.db.select().from(schema.questions).where(eq(schema.questions.id, qid));
    expect(left).toBeUndefined();
    const logged = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'session:delete'));
    expect(logged.map((l) => (l.details as { sessionId: string }).sessionId)).toContain(a);

    const detail = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${eventId}`,
      headers: admin,
    });
    expect(detail.json().sessions.map((x: { slug: string }) => x.slug)).toEqual(['second']);
  });

  it('exports CSV and PDF without identifying data, and generates QR + table cards', async () => {
    await t.app.inject({
      method: 'PATCH',
      url: `/api/admin/sessions/${s1}`,
      headers: admin,
      payload: { allowOptionalName: true },
    });
    const q = (
      await submit(t.app, s1, newDeviceToken(), 'Exported question, with "quotes"', {
        displayName: 'Chioma',
      })
    ).json();
    await setStatus(q.id, 'approved');

    const csv = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/export.csv`,
      headers: admin,
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('"Exported question, with ""quotes"""');
    expect(csv.body).not.toContain('Chioma');

    const pdf = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/export.pdf?session=${s1}`,
      headers: admin,
    });
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    const png = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/qr.png`,
      headers: admin,
    });
    expect(png.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    const svg = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/qr.svg?session=${s1}`,
      headers: admin,
    });
    expect(svg.body).toContain('<svg');

    const cards = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/table-cards.pdf?copies=2`,
      headers: admin,
    });
    expect(cards.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    const stats = await t.app.inject({
      method: 'GET',
      url: `/api/admin/events/${t.eventId}/stats`,
      headers: admin,
    });
    expect(stats.json().totals.questions).toBeGreaterThan(0);
    expect(stats.json().peak).not.toBeNull();
  });

  it('applies a custom filter list', async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/admin/settings/filter',
      headers: admin,
      payload: { terms: ['kobo thief'] },
    });
    const res = await submit(t.app, s1, newDeviceToken(), 'My partner is a kobo thief');
    const q = (await staffList(s1)).find((x) => x.id === res.json().id)!;
    expect(q.flags).toEqual(['profanity']);
  });
});

describe('anonymity', () => {
  it('stores no IPs, user agents or raw device tokens anywhere', async () => {
    const token = newDeviceToken();
    const qid = (await submit(t.app, s1, token, 'A very private question about money')).json().id;
    await setStatus(qid, 'approved');
    await t.app.inject({
      method: 'POST',
      url: `/api/public/questions/${qid}/upvote`,
      headers: {
        ...audience(token),
        'x-forwarded-for': '203.0.113.77',
        'user-agent': 'SpyPhone/1.0',
      },
      payload: { upvoted: true },
    });

    const cols = await t.db.execute(sql`
      select table_name, column_name from information_schema.columns where table_schema = 'public'`);
    const names = (cols.rows as { column_name: string }[]).map((r) => r.column_name);
    for (const bad of [/ip/i, /agent/i, /fingerprint/i, /device/i, /address/i]) {
      expect(
        names.filter((n) => bad.test(n) && n !== 'skipped_at'),
        String(bad),
      ).toEqual([]);
    }

    const tables = [
      'events',
      'sessions',
      'questions',
      'upvotes',
      'staff_users',
      'refresh_tokens',
      'audit_log',
      'settings',
    ];
    for (const table of tables) {
      const res = await t.db.execute(sql.raw(`select row_to_json(t)::text as j from ${table} t`));
      const dump = (res.rows as { j: string }[]).map((r) => r.j).join('\n');
      expect(dump, table).not.toContain(token);
      expect(dump, table).not.toContain('203.0.113.77');
      expect(dump, table).not.toContain('SpyPhone');
      expect(dump, table).not.toContain('127.0.0.1');
    }
  });

  it('never exposes submitter hashes through any API', async () => {
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/staff/sessions/${s1}`,
      headers: admin,
    });
    expect(res.body).not.toMatch(/submitter|voter_?hash|anonSalt|anon_salt/i);
  });
});
