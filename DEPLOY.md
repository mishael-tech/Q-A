# Deploying AskBox

This guide covers every supported way to run AskBox in production, including two ways to run it
**completely free**. The free-tier limits quoted here were checked in **October 2026**; providers
change them often, so re-check the linked pages before you rely on a number.

- [Which option should I pick?](#which-option-should-i-pick)
- [Why not "everything on Vercel"?](#why-not-everything-on-vercel)
- [Option A — Vercel + Render + Neon (recommended, free)](#option-a--vercel--render--neon-recommended-free)
- [Option B — Oracle Cloud Always Free VM (free, no sleeping)](#option-b--oracle-cloud-always-free-vm-free-no-sleeping)
- [Option C — Your own VPS (paid, simplest to operate)](#option-c--your-own-vps-paid-simplest-to-operate)
- [Swapping individual pieces](#swapping-individual-pieces)
- [Anonymity on managed hosts](#anonymity-on-managed-hosts)
- [Troubleshooting](#troubleshooting)

---

## Which option should I pick?

|                                | **A. Vercel + Render + Neon**       | **B. Oracle Always Free VM** | **C. VPS (Docker / PM2)**   |
| ------------------------------ | ----------------------------------- | ---------------------------- | --------------------------- |
| Cost                           | $0                                  | $0 (card needed for sign-up) | ~$5–12/month                |
| Setup effort                   | ~30 min, all in web dashboards      | ~1–2 h, Linux command line   | ~45 min, Linux command line |
| Sleeps when idle               | **API yes** (wakes in ~1 min)       | No                           | No                          |
| Capacity for 300 guests        | Probably fine — **load-test first** | Comfortable                  | Comfortable                 |
| Commercial use allowed         | **Vercel Hobby: no** (see below)    | Yes                          | Yes                         |
| Platform sees guest IPs        | Yes (Vercel + Render edge logs)     | No (you control all logs)    | No                          |
| Uses the existing Docker setup | API only                            | Everything, unchanged        | Everything, unchanged       |

**Recommendation:** use **Option A** to get online quickly and for rehearsals. It takes a few
clicks, costs nothing, and auto-deploys every `git push`. For the event night itself, do one of
the following:

- keep Option A, and keep the API awake from the morning of the event (see
  [Keep the API awake](#5-keep-the-api-awake-on-event-day)), **or**
- if this is a commercial event, you need a guaranteed no-sleep server, or you want the
  strongest anonymity story, use **Option B** (still free) or **Option C**.

Every option speaks the same protocol: REST under `/api` and Socket.IO under `/socket.io`
(WebSocket, falling back to long-polling, falling back to the app's 10-second polling).
No code changes are needed to move between them, only environment variables.

---

## Why not "everything on Vercel"?

AskBox's realtime layer is a long-running Socket.IO server that holds an open connection to every
phone in the room. Vercel runs code as short-lived serverless functions. These suit request/response
APIs but can't keep a Socket.IO server alive for a four-hour event. Vercel's `/api` proxy
(rewrites) also isn't documented to forward WebSocket upgrades to an outside server.

So Option A splits the app:

```
 Phones / staff laptops
        │  https://askbox.vercel.app            (one domain for the browser)
        ▼
 ┌──────────────── Vercel (free) ────────────────┐
 │ static web app (HTML/JS/CSS, global CDN)      │
 │ /api/*  ──proxy──┐                            │
 └──────────────────┼────────────────────────────┘
                    ▼
 ┌──────────── Render (free) ─────────────┐      ┌──── Neon (free) ────┐
 │ AskBox API (Docker, Fastify)           │─────▶│ Postgres            │
 │ /socket.io  ◀── phones connect direct  │      └─────────────────────┘
 └────────────────────────────────────────┘
```

- **HTTP API calls** go through Vercel's proxy, so to the browser everything is one domain. The
  staff login cookie stays first-party, and Safari and Chrome don't block it.
- **The realtime connection** goes straight to Render (`VITE_API_ORIGIN`). The API only accepts
  it from the origins listed in `CORS_ORIGINS`. This channel uses no cookies; staff authenticate
  with a short-lived token in the handshake.
- If WebSockets are blocked on the venue Wi-Fi, Socket.IO falls back to long-polling. If that
  fails too, pages poll every 10 seconds. Guests can always submit.
- No Redis is needed. One API instance keeps rate-limit counters in memory, and those reset when
  the service sleeps, which suits the anonymity rules.

---

## Option A — Vercel + Render + Neon (recommended, free)

**What you need:** a GitHub account, and free accounts at [vercel.com](https://vercel.com),
[render.com](https://render.com) and [neon.com](https://neon.com). All three can sign in with
GitHub. No credit card is needed.

### Free-tier limits that matter here

| Service                     | Free allowance                                                                                                                                                                                                                                                      | What it means for AskBox                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vercel Hobby**            | Static hosting + CDN, proxy rewrites. **Non-commercial personal use only** ([fair use](https://vercel.com/docs/limits/fair-use-guidelines)).                                                                                                                        | Fine for a church, community or personal event. If the event is run for profit (tickets, sponsors, a paid organiser), use Vercel Pro, Netlify, or Option B instead. |
| **Render Free web service** | Spins down after **15 min** with no traffic and takes **~1 min** to wake. **750 instance-hours/month** (enough for 24/7). No shell access. Bandwidth shared with the workspace (**5 GB/month** on the Hobby workspace plan). ([docs](https://render.com/docs/free)) | Keep it awake on event day. One event uses well under 5 GB, because the web app itself is served by Vercel, not Render.                                             |
| **Render Free Postgres**    | **Expires after 30 days.**                                                                                                                                                                                                                                          | ❌ Don't use it. That's why the database is on Neon.                                                                                                                |
| **Neon Free**               | **0.5 GB storage**, **100 compute-hours/month** per project; sleeps after 5 min idle and wakes in about a second. ([docs](https://neon.com/docs/introduction/plans))                                                                                                | Plenty. Thousands of questions take a few MB, and the database wakes faster than the API.                                                                           |

### 0. Put the code on GitHub

The project isn't committed yet. From the project folder:

```bash
git add -A
git commit -m "AskBox"
# create an empty private repo on github.com, then:
git remote add origin https://github.com/<you>/askbox.git
git push -u origin main
```

`.env` is git-ignored, so your secrets stay local. Double-check with `git status` before pushing.

### 1. Database — Neon

1. On neon.com, choose **New project**. Name it `askbox`. For the region, pick **AWS Europe
   (Frankfurt)**, the same region as the API in step 2, which keeps queries fast.
2. On the project dashboard, choose **Connect** and turn on **Connection pooling**. Copy the
   connection string. It looks like:
   `postgresql://askbox_owner:…@ep-xxx-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require`

You don't need to run anything. The API creates the tables itself on first start.

### 2. API — Render

1. On render.com, choose **New → Blueprint**, connect your GitHub repo, and select it. Render reads
   [render.yaml](render.yaml) and proposes a free web service called **askbox-api**.
2. Fill in the values it asks for:

   | Variable              | Value                                                                                                            |
   | --------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | `DATABASE_URL`        | the Neon connection string from step 1                                                                           |
   | `PUBLIC_BASE_URL`     | the address guests will use. If you don't know it yet, use `https://askbox.vercel.app` and correct it in step 4. |
   | `CORS_ORIGINS`        | same as `PUBLIC_BASE_URL` for now                                                                                |
   | `SEED_ADMIN_EMAIL`    | your email (the first admin login)                                                                               |
   | `SEED_ADMIN_PASSWORD` | a long password (12+ characters)                                                                                 |

   `JWT_SECRET` is generated for you. `SEED_ON_BOOT=true` creates your admin account and the
   _Love & Money 2026_ event on first start.

3. Choose **Apply**. The first Docker build takes about 5–8 minutes.
4. When it shows **Live**, note the URL at the top, e.g. `https://askbox-api.onrender.com`. Open
   `https://askbox-api.onrender.com/api/health` and you should see `{"ok":true}`. That page
   also checks the database connection.
5. In the service, go to **Environment** and set `SEED_ON_BOOT` to `false`. It's harmless if left
   on, but it would re-create the sample event if you ever delete it. You can also delete
   `SEED_ADMIN_PASSWORD` now.

> If Render added a suffix to the name (e.g. `askbox-api-x7k2.onrender.com`), use that exact URL
> everywhere below.

### 3. Web app — Vercel

1. Open [apps/web/vercel.json](apps/web/vercel.json) and make sure the `/api` rewrite points at
   **your** Render URL:
   ```json
   { "source": "/api/:path*", "destination": "https://askbox-api.onrender.com/api/:path*" }
   ```
   Commit and push if you changed it.
2. On vercel.com, choose **Add New → Project** and import the repo. Then:
   - **Root Directory:** `apps/web` (choose _Edit_ next to it). Leave the framework and build
     settings alone; `vercel.json` sets them.
   - **Environment Variables:**

     | Name                           | Value                                                                       |
     | ------------------------------ | --------------------------------------------------------------------------- |
     | `VITE_API_ORIGIN`              | your Render URL, e.g. `https://askbox-api.onrender.com` (no trailing slash) |
     | `ENABLE_EXPERIMENTAL_COREPACK` | `1` (makes Vercel use the pnpm version pinned in `package.json`)            |
3. Choose **Deploy**. The build first checks that `vercel.json` and `VITE_API_ORIGIN` name the
   same API host, and fails with a clear message if they don't. Then it builds and checks the
   120 KB audience bundle budget.
4. Note your site URL, e.g. `https://askbox.vercel.app`. You can rename the project in
   **Settings → General** to get a nicer `*.vercel.app` name.

### 4. Connect the two

If your Vercel URL differs from what you entered in step 2:

1. In Render, go to **askbox-api → Environment** and set `PUBLIC_BASE_URL` and `CORS_ORIGINS` to
   the Vercel URL, e.g. `https://askbox.vercel.app`. Saving redeploys the API.
2. `PUBLIC_BASE_URL` is what QR codes, table cards and reader links point to, so **set it before
   printing anything**.

**Smoke test (5 minutes):**

1. Open `https://<your-site>/api/health`. It should return `{"ok":true}`. This proves the Vercel
   proxy, the API and the database all work.
2. Open `https://<your-site>/staff` and sign in with your seed admin. Change your password.
3. Go to **Admin → Love & Money 2026 → Sessions**. Choose **Go live** on the first session (from
   the moderator view), or edit a session's status to _Open_.
4. On your phone, open `https://<your-site>/love-and-money-2026` and submit a question.
5. The question should appear in the moderator view **without a refresh**, and the connection
   badge should show live. If it appears only after about 10 seconds, the realtime connection is
   failing and the app has fallen back to polling. See [Troubleshooting](#troubleshooting).

### 5. Keep the API awake on event day

A sleeping Render service takes about a minute to wake. If the first guest of the night opens the
page while it's asleep, they see a spinner for that minute. To avoid it:

- Create a free monitor at [uptimerobot.com](https://uptimerobot.com) (or
  [cron-job.org](https://cron-job.org)) that requests `https://<your-site>/api/ping` every
  **5 minutes**. Going through the Vercel URL also checks the proxy, and you get an email if the
  site goes down.
- Use `/api/ping`, **not** `/api/health`. `/api/ping` doesn't touch the database, so Neon can
  still sleep between events. Pinging `/api/health` every 5 minutes would keep the database
  running 24/7 and use up Neon's free compute hours within the month.
- Leaving it on all month is fine: one always-on service uses ~744 of the 750 free hours. To save
  hours, enable it the day before each event.
- Once guests are connected, their live connections keep the service awake by themselves.

### 6. Capacity check (do this a week before)

Render's free instance is small (shared CPU, 512 MB RAM). AskBox is light, but 300 phones sending
and upvoting at once haven't been tested on it. Run the load test against your deployment, outside
event hours:

```bash
k6 run -e BASE_URL=https://askbox.vercel.app \
       -e API_ORIGIN=https://askbox-api.onrender.com \
       -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='…' \
       load/audience.k6.js
```

The test turns moderation off on the first session during the run and restores it afterwards.
Delete the test questions afterwards (Admin → Sessions → Delete, or use a throwaway event).

If p95 latency stays under ~1 s with no errors, you're fine. If not, you have two choices:

- Temporarily switch the Render service to the **Starter** instance type in **Settings →
  Instance Type** (paid, billed by the hour). Switch it back after the event.
- Use Option B.

### 7. Custom domain (optional)

1. In Vercel, go to **Settings → Domains** and add e.g. `ask.loveandmoney.ng`. Follow the DNS
   instructions.
2. In Render, set `PUBLIC_BASE_URL=https://ask.loveandmoney.ng` and
   `CORS_ORIGINS=https://ask.loveandmoney.ng,https://askbox.vercel.app`.
3. Regenerate QR codes and table cards after the change.

### Updating

Push to `main`. Vercel rebuilds the web app, and Render rebuilds the API only when `apps/api`,
`packages/shared` or the lockfile changed. Database migrations run automatically when the API
starts. **Don't deploy during a live session**: the API restarts, and phones reconnect within a
few seconds, but there's no reason to risk it.

### Backups

On the Neon free plan you can restore to any point in the last few hours from the dashboard (the
window is short on free; check your project's settings). After each event, also download the CSV
and PDF exports from **Admin → Exports**. Those are your permanent record.

---

## Option B — Oracle Cloud Always Free VM (free, no sleeping)

This runs the **existing Docker Compose stack, unchanged**, on a free virtual machine that never
sleeps: Postgres, Redis, the API and Nginx together. Oracle's Always Free tier includes Arm
(Ampere A1) VMs with up to 4 CPUs and 24 GB RAM in total, far more than AskBox needs.

**Catches:** sign-up needs a credit or debit card for identity checks (you aren't charged on the
Always Free tier). Free Arm capacity is sometimes "out of stock" in popular regions; retry later or
pick another home region at sign-up (this can't be changed afterwards). You manage the server
yourself.

1. **Create the VM:** at [cloud.oracle.com](https://cloud.oracle.com), go to **Compute → Instances →
   Create**. Choose image **Ubuntu 24.04**, shape **VM.Standard.A1.Flex** with 2 OCPU and 12 GB,
   add your SSH key, and create it. Note the public IP.
2. **Open the firewall:** in the instance's **Subnet → Security list**, add ingress rules for TCP
   **80** and **443** from `0.0.0.0/0`. Ubuntu on Oracle also has its own firewall. On the VM:
   ```bash
   sudo iptables -I INPUT 6 -p tcp -m multiport --dports 80,443 -j ACCEPT
   sudo netfilter-persistent save
   ```
3. **Get a free domain name** (needed for HTTPS) if you don't have one: e.g. a free subdomain from
   [duckdns.org](https://www.duckdns.org) pointing at the VM's IP.
4. **Install Docker and run AskBox:**
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER && newgrp docker
   git clone https://github.com/<you>/askbox.git && cd askbox
   cp .env.example .env    # set POSTGRES_PASSWORD, JWT_SECRET, PUBLIC_BASE_URL=https://<your-domain>,
                           # SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD
   docker compose up -d --build
   docker compose exec api node dist/seed.js
   ```
   All images used are multi-arch, so they run on Arm.
5. **HTTPS:** follow [README → Deploying to a VPS](README.md#deploying-to-a-vps-docker-compose)
   from the host-Nginx step onward. It installs Nginx with
   [deploy/nginx/askbox-host.conf](deploy/nginx/askbox-host.conf) and a free Let's Encrypt
   certificate via certbot.

Leave `CORS_ORIGINS` and `VITE_API_ORIGIN` **empty**. Everything is on one domain.

---

## Option C — Your own VPS (paid, simplest to operate)

Any VPS with 1 vCPU and 1–2 GB RAM (Hetzner, DigitalOcean, Contabo, a local Nigerian provider…)
works, with Docker Compose or PM2. Follow [README.md](README.md#deploying-to-a-vps-docker-compose).
It's the same as Option B without the Oracle-specific steps.

---

## Swapping individual pieces

The pieces in Option A are interchangeable. What each replacement must support:

| Piece                      | Must support                                                | Free alternatives                                                                                                                                                            | Notes                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web (instead of Vercel)    | Static hosting **and** proxying `/api/*` to an external URL | **Netlify** (`/api/*  https://askbox-api.onrender.com/api/:splat  200` in `apps/web/public/_redirects`); **Cloudflare Pages** (needs a small Pages Function to proxy `/api`) | Check each provider's commercial-use terms. Build command: `pnpm run build`; output `dist`; same `VITE_API_ORIGIN`.                                                          |
| API (instead of Render)    | A long-running Docker container with WebSockets             | **Koyeb** free instance; Google **Cloud Run** (free monthly quota, card required)                                                                                            | Use [apps/api/Dockerfile](apps/api/Dockerfile) with the repo root as build context. Set the same env vars as `render.yaml`. Run **one** instance unless you add `REDIS_URL`. |
| Database (instead of Neon) | Postgres 14+                                                | **Supabase** free (pauses after a week without activity; un-pause it before the event)                                                                                       | Use its pooled connection string with `sslmode=require`.                                                                                                                     |
| Redis                      | Only needed for **more than one** API instance              | Upstash free                                                                                                                                                                 | Not needed on any free option here. If used, it must not persist data (see README → Anonymity).                                                                              |

> **Don't** run the API as Vercel/Netlify serverless functions. Socket.IO needs one long-lived
> process, and in-memory rate limits would be split across short-lived instances.

---

## Anonymity on managed hosts

AskBox itself never stores or logs IP addresses, user agents or question text in server logs,
whatever the host. On managed platforms (Vercel, Render, Netlify, Koyeb…), though, **the platform's
own edge and load balancer keep request logs that include visitor IP addresses**. You can't turn
that off, and it's outside AskBox's control. Those logs don't contain question text, which travels
in request bodies, and they can't be linked to a question through AskBox's database.

- The audience-page note ("We don't collect your name, number or IP address with your question")
  stays accurate: AskBox doesn't.
- If your audience needs the strongest guarantee, use **Option B or C**. Then you control every
  log, and the shipped Nginx config writes no IPs at all.

---

## Troubleshooting

| Symptom                                                          | Likely cause and fix                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First page load hangs ~1 min, then works                         | Render was asleep. Set up the [keep-awake monitor](#5-keep-the-api-awake-on-event-day).                                                                                                                                                                                                                               |
| `/api/ping` on the Vercel URL returns 404 or Vercel's error page | The `vercel.json` rewrite points at the wrong Render URL. Fix it, commit, push.                                                                                                                                                                                                                                       |
| Vercel build fails with `✗ Vercel config: …`                     | Read the message: `VITE_API_ORIGIN` is missing, has a trailing path, or doesn't match `vercel.json`.                                                                                                                                                                                                                  |
| Vercel build fails installing pnpm                               | Add `ENABLE_EXPERIMENTAL_COREPACK=1` to the Vercel project's environment variables and redeploy.                                                                                                                                                                                                                      |
| Questions show up only after ~10 s; the "live" badge is off      | The realtime connection is failing and the app is polling. Check that `CORS_ORIGINS` on Render exactly matches the site's origin (`https://…`, no trailing slash, every domain you use), and that `VITE_API_ORIGIN` is the Render URL. Redeploy Vercel after changing `VITE_API_ORIGIN`; it's baked in at build time. |
| Staff sign-in works, then you're logged out on refresh           | The refresh cookie isn't being kept. Make sure you open the **Vercel** URL, not the Render URL directly, and that `COOKIE_SECURE` isn't set to `false`.                                                                                                                                                               |
| Render deploy fails: `Invalid environment configuration`         | The log lists the bad variable. Usually `PUBLIC_BASE_URL`/`CORS_ORIGINS` lack `https://`, or `DATABASE_URL` is missing.                                                                                                                                                                                               |
| Render deploy fails at `pnpm install` with a cache-mount error   | Render's builder doesn't support `RUN --mount=type=cache`. Remove `--mount=type=cache,id=pnpm,target=/pnpm/store` from `apps/api/Dockerfile`.                                                                                                                                                                         |
| Can't delete a session                                           | Close it first (Edit → Status → Closed). Open sessions can't be deleted, so nobody is mid-question when it vanishes.                                                                                                                                                                                                  |
| Neon says compute hours are used up                              | Something is querying the database around the clock. Point uptime monitors at `/api/ping`, not `/api/health`.                                                                                                                                                                                                         |
| Render free hours ran out                                        | All free services are suspended until the 1st of next month. Upgrade the instance, or move the API to Option B.                                                                                                                                                                                                       |
