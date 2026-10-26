// k6 load test: 300 concurrent audience members on one session.
// Each virtual guest opens the event page, holds a Socket.IO WebSocket like a real phone,
// submits a question about once a minute, checks "my questions", and upvotes.
//
//   k6 run -e BASE_URL=https://ask.example.com -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... load/audience.k6.js
// Split hosting (Vercel + Render): also pass -e API_ORIGIN=https://askbox-api.onrender.com,
// because the realtime connection goes straight to the API host.
//
// setup() signs in as admin, makes the first session of the sample event live and turns
// moderation off for the run (so there are questions to upvote); teardown() restores it.
// NOTE: all virtual users share your IP. The per-IP limits (600 submits/min, 3000 upvotes/min)
// are sized for a whole venue behind one Wi-Fi, so this test fits inside them.
import http from 'k6/http';
import { check } from 'k6';
import { setTimeout } from 'k6/timers';
import { Counter, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/experimental/websockets';
import { randomBytes } from 'k6/crypto';
import encoding from 'k6/encoding';

const BASE = __ENV.BASE_URL || 'http://localhost:5173';
const SOCKET_BASE = __ENV.API_ORIGIN || BASE;
const EVENT = __ENV.EVENT_SLUG || 'love-and-money-2026';
const VUS = Number(__ENV.VUS || 300);

export const options = {
  scenarios: {
    audience: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: VUS },
        { duration: '4m', target: VUS },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:submit}': ['p(95)<800'],
    'http_req_duration{name:upvote}': ['p(95)<500'],
    'http_req_duration{name:snapshot}': ['p(95)<800'],
    ws_connect_ok: ['count>0'],
  },
};

const wsConnected = new Counter('ws_connect_ok');
const wsMessages = new Counter('ws_messages');
const submitTime = new Trend('submit_ms', true);

function uuid() {
  const b = new Uint8Array(randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const json = { 'content-type': 'application/json' };

export function setup() {
  const login = http.post(
    `${BASE}/api/auth/login`,
    JSON.stringify({ email: __ENV.ADMIN_EMAIL, password: __ENV.ADMIN_PASSWORD }),
    { headers: json },
  );
  check(login, { 'admin login': (r) => r.status === 200 });
  const auth = { ...json, authorization: `Bearer ${login.json('accessToken')}` };
  const ev = http.get(`${BASE}/api/public/events/${EVENT}`).json();
  const session = ev.sessions[0];
  http.post(`${BASE}/api/staff/sessions/${session.id}/go-live`, null, { headers: auth });
  http.patch(
    `${BASE}/api/staff/sessions/${session.id}`,
    JSON.stringify({ moderationEnabled: false }),
    { headers: auth },
  );
  return { sessionId: session.id, auth, moderationWas: session.moderationEnabled };
}

export default function (data) {
  const token = encoding.b64encode(randomBytes(24), 'rawurl');
  const dev = { ...json, 'x-anon-token': token };
  const { sessionId } = data;

  // Open the page like a phone would.
  http.get(`${BASE}/${EVENT}`, { tags: { name: 'html' } });
  http.get(`${BASE}/api/public/events/${EVENT}`, { tags: { name: 'snapshot' } });

  const wsUrl = `${SOCKET_BASE.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
  const ws = new WebSocket(wsUrl);
  ws.onmessage = (e) => {
    const msg = String(e.data);
    if (msg === '2') return ws.send('3'); // Engine.IO ping → pong
    if (msg.startsWith('0')) return ws.send('40'); // open → connect Socket.IO namespace
    if (msg.startsWith('40')) {
      wsConnected.add(1);
      return ws.send(`42${JSON.stringify(['join', { room: `session:${sessionId}:public` }])}`);
    }
    if (msg.startsWith('42')) wsMessages.add(1);
  };

  // ~5 minutes of activity per guest. Timers (not sleep) keep the WebSocket event loop
  // running, so Engine.IO pings are answered like a real browser would.
  let round = 0;
  const act = () => {
    const snap = http.get(`${BASE}/api/public/sessions/${sessionId}`, {
      tags: { name: 'snapshot' },
    });
    check(snap, { 'snapshot 200': (r) => r.status === 200 });

    const t0 = Date.now();
    const sub = http.post(
      `${BASE}/api/public/sessions/${sessionId}/questions`,
      JSON.stringify({
        body: `Load test question ${__VU}-${round}: how do we budget as a couple?`,
        clientRef: uuid(),
      }),
      { headers: dev, tags: { name: 'submit' } },
    );
    submitTime.add(Date.now() - t0);
    check(sub, { 'submit 201': (r) => r.status === 201 });

    const qs = (snap.json('questions') || []).filter((q) => q.status === 'approved');
    for (let i = 0; i < Math.min(3, qs.length); i++) {
      const q = qs[Math.floor(Math.random() * qs.length)];
      const up = http.post(
        `${BASE}/api/public/questions/${q.id}/upvote`,
        JSON.stringify({ upvoted: true }),
        {
          headers: dev,
          tags: { name: 'upvote' },
        },
      );
      check(up, { 'upvote 200': (r) => r.status === 200 });
    }
    http.get(`${BASE}/api/public/sessions/${sessionId}/mine`, {
      headers: dev,
      tags: { name: 'mine' },
    });

    round += 1;
    if (round >= 5) ws.close();
    else setTimeout(act, 30_000 + Math.random() * 25_000);
  };
  setTimeout(act, Math.random() * 5000);
}

export function teardown(data) {
  http.patch(
    `${BASE}/api/staff/sessions/${data.sessionId}`,
    JSON.stringify({ moderationEnabled: data.moderationWas }),
    { headers: data.auth },
  );
}
