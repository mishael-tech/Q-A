import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestApp, login, newDeviceToken, sessionIds, submit, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

it('keeps naira signs, accents and emoji intact end to end', async () => {
  const admin = await login(t.app);
  const [s] = await sessionIds(t);
  await t.app.inject({
    method: 'POST',
    url: `/api/staff/sessions/${s!.id}/go-live`,
    headers: admin,
  });
  const body = 'Is ₦500k/month enough for a family in Lagos? Àdùnní asks 💸';
  const res = await submit(t.app, s!.id, newDeviceToken(), body);
  expect(res.json().body).toBe(body);
  const csv = await t.app.inject({
    method: 'GET',
    url: `/api/admin/events/${t.eventId}/export.csv?scope=all`,
    headers: admin,
  });
  expect(csv.body).toContain(body);
});
