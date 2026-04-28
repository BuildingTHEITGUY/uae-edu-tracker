# UAE Education Change Tracker — Phase 1 Setup Guide

## What you'll have at the end of this guide

A live Cloudflare Worker that:
- Scrapes 6 public UAE education RSS feeds every 4 hours automatically
- Classifies every item as 🔴 Urgent / 🟡 Plan Now / 🟢 On Radar / ⚫ Expired
- Stores results in Cloudflare KV (a key-value store — completely free)
- Serves a JSON API your frontend calls

Total cost: **$0/month** (Cloudflare free tier covers all of this)

---

## Prerequisites (install these first)

| Tool | Install command | Why needed |
|------|----------------|------------|
| Node.js 18+ | https://nodejs.org | Required by Wrangler |
| Wrangler CLI | `npm install -g wrangler` | Cloudflare's deploy tool |
| A Cloudflare account | https://dash.cloudflare.com/sign-up | Free, takes 2 minutes |

---

## Step 1 — Clone and install

```bash
# Download the project files to your computer
# (If you received them as a zip, just unzip and cd into the folder)

cd uae-edu-tracker/worker
npm install
```

You should see wrangler install with no errors.

---

## Step 2 — Log in to Cloudflare

```bash
wrangler login
```

This opens a browser window. Log in to your Cloudflare account and click **Allow**.
You should see: `Successfully logged in.`

---

## Step 3 — Create your KV namespace

KV (Key-Value) is Cloudflare's free storage where scraped data is cached.

```bash
# Create the production namespace
wrangler kv:namespace create EDU_KV

# Create the preview namespace (used during local development)
wrangler kv:namespace create EDU_KV --preview
```

Each command prints output like this:
```
✅ Created namespace "uae-edu-tracker-worker-EDU_KV"
   id = "abc123def456..."
```

**Copy both IDs** and paste them into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding    = "EDU_KV"
id         = "abc123def456..."        ← paste production ID here
preview_id = "xyz789..."              ← paste preview ID here
```

---

## Step 4 — Set your refresh secret

This protects the manual `/api/refresh` endpoint so only you can trigger it.

```bash
wrangler secret put REFRESH_SECRET
```

When prompted, enter any long random string, for example:
```
uae-edu-2026-supersecret-refresh-key
```

Press Enter. You'll see: `✅ Successfully created secret REFRESH_SECRET`

---

## Step 5 — Test locally

```bash
npm run dev
```

Wrangler starts a local server at `http://localhost:8787`.

Open these URLs in your browser to verify everything works:

| URL | Expected result |
|-----|----------------|
| `http://localhost:8787/api/health` | `{"status":"ok"}` |
| `http://localhost:8787/api/updates` | Array of classified education items |
| `http://localhost:8787/api/stats` | Counts by urgency level |

If `/api/updates` returns items — your feeds are working!

**Troubleshooting common issues:**

- **"Failed to fetch feed: moe"** — MoE's RSS might be temporarily down. The worker handles this gracefully and returns results from other feeds.
- **"KV namespace not found"** — Double-check the IDs in `wrangler.toml` match what the CLI printed.
- **Empty results** — Some feeds need time. Try `POST /api/refresh` to force a fresh scrape.

---

## Step 6 — Deploy to Cloudflare

```bash
npm run deploy
```

You'll see:
```
✅ Deployed uae-edu-tracker-worker
   https://uae-edu-tracker-worker.<your-subdomain>.workers.dev
```

**That URL is your live API!** Save it — you'll plug it into the frontend next.

---

## Step 7 — Verify the live deployment

Test your live API (replace with your actual Worker URL):

```bash
# Check health
curl https://uae-edu-tracker-worker.YOUR-SUBDOMAIN.workers.dev/api/health

# Get all updates
curl https://uae-edu-tracker-worker.YOUR-SUBDOMAIN.workers.dev/api/updates

# Get only urgent items
curl https://uae-edu-tracker-worker.YOUR-SUBDOMAIN.workers.dev/api/updates?urgency=urgent

# Manually trigger a scrape (use your secret)
curl -X POST https://uae-edu-tracker-worker.YOUR-SUBDOMAIN.workers.dev/api/refresh \
  -H "x-refresh-secret: uae-edu-2026-supersecret-refresh-key"
```

---

## Step 8 — Verify cron is scheduled

```bash
wrangler tail
```

Leave this running. Every 4 hours you'll see log lines like:
```
Cron triggered at 2026-04-26T08:00:00.000Z
✓ moe: 12 entries
✓ wam_edu: 8 entries
Stored 47 classified items
```

To check cron status in the dashboard:
1. Go to https://dash.cloudflare.com
2. Click **Workers & Pages** → your worker
3. Click **Triggers** tab — you'll see the cron listed

---

## Step 9 — Connect to your frontend

In your frontend JavaScript, replace the hardcoded `DATA` array with a real API call:

```javascript
// Replace this at the top of your tracker frontend:
async function loadUpdates() {
  const res  = await fetch('https://uae-edu-tracker-worker.YOUR-SUBDOMAIN.workers.dev/api/updates');
  const data = await res.json();
  return data.items;
}

// Then in your render() function:
const DATA = await loadUpdates();
```

---

## Your API endpoints — quick reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/updates` | All classified items (JSON) |
| GET | `/api/updates?urgency=urgent` | Filter by urgency |
| GET | `/api/updates?source=khda` | Filter by source |
| GET | `/api/stats` | Counts: urgent / plan / radar / expired |
| GET | `/api/health` | Health check + last sync timestamp |
| POST | `/api/refresh` | Force a fresh scrape (requires `x-refresh-secret` header) |

---

## Adding new RSS sources

Edit `worker/src/feeds.js` and add an entry to the `SOURCES` array:

```javascript
{
  id:       'adek',
  name:     'ADEK — Abu Dhabi',
  url:      'https://www.adek.gov.ae/en/news/rss',   // ← real ADEK feed URL
  type:     'rss',
  category: 'Regulation',
  tags:     ['ADEK', 'Abu Dhabi', 'Private'],
  prof:     ['adek', 'private'],
},
```

Then redeploy: `npm run deploy`

---

## Phase 2 preview (next step)

Once Phase 1 is live, Phase 2 adds AI-powered classification:
- Claude API call to auto-extract deadlines from article text
- Smarter urgency scoring using semantic understanding
- Duplicate detection across sources covering the same story

---

## File structure reference

```
worker/
├── src/
│   ├── index.js        ← Main Worker + HTTP routes + cron handler
│   ├── feeds.js        ← RSS feed sources + XML parser
│   ├── classifier.js   ← Urgency classification engine
│   └── utils.js        ← CORS helpers + JSON response wrappers
├── wrangler.toml       ← Cloudflare Worker config (KV IDs go here)
└── package.json        ← npm scripts
```
