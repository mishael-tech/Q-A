import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect } from 'socket.io-client';
import { createTestApp, type TestApp } from './helpers';

// Split hosting (web on Vercel, API elsewhere): only the listed web origins may open the
// realtime connection from a browser.
let t: TestApp;
let url: string;

beforeAll(async () => {
  t = await createTestApp({ listen: true, env: { CORS_ORIGINS: 'https://askbox.vercel.app/' } });
  const addr = t.app.server.address();
  url = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
});
afterAll(() => t.close());

function tryConnect(origin?: string, transport: 'websocket' | 'polling' = 'websocket') {
  const s = connect(url, {
    path: '/socket.io',
    transports: [transport],
    forceNew: true,
    reconnection: false,
    extraHeaders: origin ? { origin } : {},
  });
  return new Promise<boolean>((resolve) => {
    s.once('connect', () => resolve(true));
    s.once('connect_error', () => resolve(false));
  }).finally(() => s.close());
}

describe('realtime origin allow-list', () => {
  it('accepts the configured web origin and the public origin', async () => {
    expect(await tryConnect('https://askbox.vercel.app')).toBe(true);
    expect(await tryConnect('https://askbox.vercel.app', 'polling')).toBe(true);
    expect(await tryConnect('https://ask.test')).toBe(true);
  });

  it('rejects other browser origins', async () => {
    expect(await tryConnect('https://evil.example')).toBe(false);
    expect(await tryConnect('https://evil.example', 'polling')).toBe(false);
  });

  it('still lets non-browser clients (no Origin header) connect', async () => {
    expect(await tryConnect()).toBe(true);
  });
});
