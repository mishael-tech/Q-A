# AskBox: anonymous live Q&A for events

Guests scan one QR code and send questions anonymously. A moderator screens them, a speaker
or reader reads them aloud, and a projector shows the question being answered.

First deployment: **Love & Money 2026**, a dinner and award night on 11 December 2026.

```
apps/api         Fastify + Drizzle + Socket.IO (TypeScript)
apps/web         React + Vite + Tailwind + TanStack Query
packages/shared  zod schemas, types, constants, state machine, profanity/contact filter
deploy/          Nginx configs (host TLS proxy, PM2 setup) and PM2 ecosystem file
load/            k6 load test (300 concurrent guests)
```

| Who                                     | URL                                              |
| --------------------------------------- | ------------------------------------------------ |
| Guests (the one QR for the whole night) | `/{eventSlug}`, e.g. `/love-and-money-2026`      |
| A single session                        | `/{eventSlug}/s/{sessionSlug}`                   |
| Projector                               | `/{eventSlug}/screen`                            |
| Staff (moderate, reader view, admin)    | `/staff`, `/admin`                               |
| Guest reader (no account)               | `/read#<secret>` (made in the moderator console) |

---

## Quick start

Requirements: **Node 22.12+** and **pnpm** (`corepack enable`).

### Try it in 1 minute (no Docker, no Postgres)

```bash
pnpm install
pnpm dev:lite
```

This runs the real API on an embedded Postgres (PGlite, stored in `apps/api/.pglite`) plus the
web app with hot reload. Open http://localhost:5173/love-and-money-2026 and
http://localhost:5173/staff (`admin@askbox.local` / `admin-password-123`).

### Normal development (real Postgres + Redis)

```bash
cp .env.example .env                                   # defaults work for local dev
docker compose -f docker-compose.dev.yml up -d postgres redis
pnpm install
pnpm db:migrate
SEED_ADMIN_PASSWORD='a-long-password' pnpm db:seed     # sample event + admin
pnpm dev                                               # API :4000, web :5173 (both hot reload)
```

Or run everything in containers: `docker compose -f docker-compose.dev.yml --profile app up`.

### Useful scripts

| Command                                        | What it does                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                                    | Unit tests (state machine, filter) and API integration tests (submit, moderate, read, realtime, anonymity, restart) |
| `pnpm typecheck` / `pnpm lint` / `pnpm format` | Strict TS, ESLint, Prettier                                                                                         |
| `pnpm build`                                   | Builds the API (tsup) and web (Vite)                                                                                |
| `pnpm check:bundle`                            | Fails if the audience JS exceeds 120 KB gzipped (currently ~105 KB)                                                 |
| `pnpm db:generate`                             | New migration after editing `apps/api/src/db/schema.ts`                                                             |

---

## Environment variables

Validated at boot with zod. The API prints what's wrong and exits if anything is invalid.
See [.env.example](.env.example).

| Variable                                   | Required | Default                          | Notes                                                                                                             |
| ------------------------------------------ | -------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_BASE_URL`                          | ✓        |                                  | Public origin, e.g. `https://ask.example.com`. Used in QR codes, table cards and links.                           |
| `JWT_SECRET`                               | ✓        |                                  | ≥ 32 chars. `openssl rand -base64 48`                                                                             |
| `DATABASE_URL`                             | ✓        |                                  | Postgres URL. Docker Compose sets it for you.                                                                     |
| `POSTGRES_PASSWORD`                        | Docker   |                                  | Password for the bundled Postgres container.                                                                      |
| `REDIS_URL`                                |          | (empty)                          | Empty = single-instance mode (in-memory rate limits). Set it to share Socket.IO and rate limits across instances. |
| `TRUST_PROXY`                              |          | `loopback,linklocal,uniquelocal` | Which proxies' `X-Forwarded-For` to trust.                                                                        |
| `COOKIE_SECURE`                            |          | `true` in production             | Set `false` only for plain-HTTP testing.                                                                          |
| `LOG_LEVEL`                                |          | `info`                           | `fatal` … `trace`, or `silent`                                                                                    |
| `HOST` / `PORT`                            |          | `0.0.0.0` / `4000`               |                                                                                                                   |
| `DATABASE_POOL_MAX`                        |          | `20`                             |                                                                                                                   |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | seed     | `admin@askbox.local` / random    | Without a password, the seed prints a temporary one that must be changed at first sign-in.                        |
| `WEB_BIND`                                 | Docker   | `127.0.0.1:8080`                 | Where the web container listens.                                                                                  |
| `CORS_ORIGINS`                             | split    | (empty)                          | Split hosting only (e.g. Vercel + Render): web origins allowed to open the realtime connection.                   |
| `SEED_ON_BOOT`                             |          | `false`                          | Runs the idempotent seed when the container starts. For hosts with no shell (Render free).                        |
| `VITE_API_ORIGIN` (web build)              | split    | (empty)                          | Split hosting only: API origin for the realtime connection. Set in the Vercel project.                            |

---

## Deploying to a VPS (Docker Compose)

> **Want to host it for free?** See [DEPLOY.md](DEPLOY.md). It compares every option and walks
> through Vercel + Render + Neon ($0, about 30 minutes in web dashboards) and an Oracle Cloud
> Always Free VM (runs this Docker setup unchanged).

Tested shape: one small VPS (2 vCPU / 2 GB is plenty for 300+ guests), Ubuntu, Docker, host Nginx.

```bash
# 1. DNS: point ask.example.com at the VPS.
# 2. On the VPS:
git clone <repo> /srv/askbox && cd /srv/askbox
cp .env.example .env
#    edit .env: PUBLIC_BASE_URL=https://ask.example.com, JWT_SECRET, POSTGRES_PASSWORD
docker compose up -d --build                      # postgres, redis, api, web (migrations run automatically)
docker compose exec -e SEED_ADMIN_EMAIL=you@example.com api node dist/seed.js   # prints a temporary password

# 3. TLS + WebSocket proxy on the host:
sudo apt install nginx certbot python3-certbot-nginx
sudo cp deploy/nginx/askbox-host.conf /etc/nginx/sites-available/askbox   # replace ask.example.com
sudo ln -s /etc/nginx/sites-available/askbox /etc/nginx/sites-enabled/
sudo certbot --nginx -d ask.example.com
sudo nginx -t && sudo systemctl reload nginx
```

Updates: `git pull && docker compose up -d --build`. The API drains connections on `SIGTERM`, and
clients reconnect and resync automatically.

Backups: `docker compose exec postgres pg_dump -U askbox askbox | gzip > askbox-$(date +%F).sql.gz`

### Alternative: PM2 (no Docker)

```bash
# Postgres 16 installed on the host; Redis optional.
pnpm install --frozen-lockfile && pnpm build
cp .env.example .env    # set DATABASE_URL to your Postgres, plus the other required vars
(cd apps/api && node --env-file=../../.env dist/migrate.js && node --env-file=../../.env dist/seed.js)
pm2 start deploy/pm2/ecosystem.config.cjs && pm2 save && pm2 startup
sudo cp deploy/nginx/askbox-pm2.conf /etc/nginx/sites-available/askbox   # serves apps/web/dist, proxies API
sudo certbot --nginx -d ask.example.com
```

Run one API instance. Several instances need `REDIS_URL` **and** sticky sessions in Nginx.

---

## Anonymity guarantees

These are enforced in code and checked by tests (`apps/api/test/flows.test.ts → anonymity`,
`realtime.test.ts → logs`).

1. **No IP addresses, user agents or device fingerprints are stored.** The schema has no such
   columns. A test inspects `information_schema` and dumps every table to check that the client
   IP, user agent and raw device token appear nowhere.
2. **Device identity is a random token kept only on the guest's phone.** The server stores
   `HMAC-SHA256(event salt, token)` and uses it only to show "Your questions" and to allow one
   upvote per device. Each event has its own salt. Rotating it (Admin → Event → Danger zone)
   permanently unlinks devices from their past questions.
3. **Rate limiting is ephemeral.** Counters live in process memory, or in a Redis with
   persistence turned off. Keys are HMACs whose secret rotates every hour. IP-keyed windows last
   ≤ 10 minutes. Nothing about rate limiting ever touches Postgres.
4. **No request bodies, IPs or headers in logs.** The API logs method, path, status and timing
   only. Database errors are logged without their parameters. Both Nginx configs use an access
   log format with no IP, query string or user agent. Postgres statement logging is off.
5. **No analytics and no third-party scripts, fonts or images.** A strict CSP (`default-src 'self'`)
   blocks them anyway.
6. **Staff never see identifying data, because none exists.** Staff APIs are tested to never
   include hashes or salts. Exports contain only the (moderator-edited) question text, status,
   upvotes and times. Names are left out.
7. **The guest reader link** lives in the URL fragment, which browsers never send to servers.
   Only its hash is stored, and it can be rotated or revoked.

The submit page says: _"Anonymous by design. We don't collect your name, number or IP address
with your question."_ Optional names are off by default and clearly marked optional.

Caveat: the infrastructure provider and anyone with root on the VPS could add their own logging.
Keep the VPS locked down, and don't put a CDN or WAF that logs IPs in front of it unless you
accept that.

---

## Event-night runbook

### The week before

- [ ] `docker compose ps`: all four services healthy. `curl https://ask.example.com/api/health` returns `{"ok":true}`.
- [ ] Admin → Event: status **Live**, brand colour and logo set, sessions in the right order with start times.
- [ ] Admin → QR & print: print the **event** table cards (one QR for the whole night). Test-scan a printed card with 2–3 different phones.
- [ ] Admin → Staff: create moderator and reader accounts. Each person signs in once and changes their temporary password.
- [ ] Do a full rehearsal on real phones on mobile data: submit → approve → "Read this next" → projector shows it → "Done".
- [ ] Throttle a laptop to "Slow 3G" in DevTools and submit a question: "Sent" should appear in under 3 s.
- [ ] Optional: run the load test against a staging copy (see below).
- [ ] Admin → Filter: review the word list and add any local terms.

### Doors open (about 60 min before)

- [ ] Projector laptop: open `/{event}/screen` in full screen (F11). The screen stays awake (Wake Lock). Plug the laptop into power.
- [ ] Moderator laptop: `/staff` → session → **Moderate**. Click once anywhere to enable the new-question sound.
- [ ] Reader: sign in and open **Reader view**, or send a guest the reader link (Moderator → settings → _Create link_). Tablets: plug them in.
- [ ] If the venue Wi-Fi is weak, prefer mobile data (or a dedicated hotspot) for the staff devices.

### Running a session

- **Start a session:** Moderator console → **Make live**. This opens it and closes any other open session, and every phone on the event QR switches over automatically.
- **Stop new questions:** **Close questions**. Upvotes and reading continue.
- **No moderator available?** Turn **Moderation** off: clean questions go live instantly, filtered ones (profanity, phone numbers, emails…) wait in Pending.
- **Keys:** `J`/`K` move · `A` approve · `R` reject · `E` edit · `P` pin · `D` done · `M` merge · `X` select · `1`–`4` switch columns.
- **Identifying details in a question?** Use **Edit**. The audience sees your version; staff still see the original.
- **Duplicates:** **Merge…** into the better-worded one. Upvotes combine.

### If something goes wrong

| Symptom                                                  | What to do                                                                                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Amber "Reconnecting…" bar, or a yellow dot on the reader | The live connection dropped. Pages keep working and refresh every 10 s. When the network is back they reconnect and resync on their own. Nothing is lost.    |
| Venue Wi-Fi is down for guests                           | Guests' questions are saved on their phones ("Sending…") and sent automatically when they're back online. Ask people to switch to mobile data.               |
| Projector frozen or stale                                | Press F5. It reloads into the current state.                                                                                                                 |
| Moderator laptop died                                    | Sign in on any other device. All state lives on the server.                                                                                                  |
| API or server restarted                                  | Nothing to do. Questions are in Postgres and clients reconnect within a few seconds. Check with `docker compose ps` and `docker compose logs --tail=50 api`. |
| Guest reader link leaked                                 | Moderator console → settings → **Revoke** (or **New link**, which revokes the old one).                                                                      |
| A guest's "Your questions" disappeared                   | Their phone cleared site data or uses private browsing. Their questions still exist; they just can't be linked to that phone any more.                       |
| Spam flood                                               | Turn moderation on (if it was off), then bulk-select → **Reject all**. Per-device limits already cap each phone at 5/min and 30/hour.                        |

### After the event

- Admin → Exports: CSV or PDF per session or for the whole event (approved, answered, or everything).
- Admin → Stats: questions per session, approval rate, peak submission times.
- Optional: Admin → Event → **Rotate anonymity salt** to cut device links for good, then set the event to **Archived**.

---

## Testing

```bash
pnpm test        # 21 unit + 36 integration tests, no database server needed (PGlite)
```

- `packages/shared/test`: state transitions, queue order, profanity filter (English + Pidgin), contact-info detection.
- `apps/api/test/flows.test.ts`: submit (closed sessions, idempotent retries, length limits, honeypot, rate limits, flags), moderate (approve, reject, edit, bulk, merge, pin, audit), upvotes, the read flow over a secret link, session switching, no-moderation mode, auth and roles, CSRF, admin CRUD, exports, QR and PDF, custom filter, **anonymity** (DB inspection).
- `apps/api/test/realtime.test.ts`: staff-only rooms, pending never sent to public rooms, approved question delivered in < 1 s, debounced upvotes, projector updates, **no question text, tokens or IPs in logs**, **survives a server restart**.

### Load test (k6)

```bash
k6 run -e BASE_URL=https://staging.example.com \
       -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD=... \
       load/audience.k6.js            # 300 guests by default; -e VUS=500 to push harder
```

Each virtual guest holds a Socket.IO WebSocket, submits about once a minute, checks "my
questions" and upvotes. The test turns moderation off for the run and restores it afterwards.
Thresholds: < 1 % errors, p95 submit < 800 ms, p95 upvote < 500 ms.

---

More detail on design choices: [DECISIONS.md](DECISIONS.md).
