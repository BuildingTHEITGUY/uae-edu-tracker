/**
 * UAE Education Change Tracker — Cloudflare Worker
 * Phase 1: RSS Scraper + Classifier + KV Cache API
 *
 * Endpoints:
 *   GET /api/updates          → returns all classified updates (JSON)
 *   GET /api/updates?urgency=urgent  → filter by urgency
 *   GET /api/stats            → summary counts
 *   GET /api/health           → health check + last sync time
 *   POST /api/refresh         → manually trigger a refresh (use secret header)
 */

import { fetchAllFeeds } from './feeds.js';
import { classifyEntry }  from './classifier.js';
import { corsHeaders, jsonResponse, errorResponse } from './utils.js';

const KV_UPDATES_KEY = 'updates:all:v2';
const KV_META_KEY = 'meta:last_sync:v2';

export default {
  // ─── HTTP handler ───────────────────────────────────────────────────────────
  async fetch(request, env, ctx) {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method;

    // Allow CORS preflight from any origin (your Pages site will call this)
    if (method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // GET /api/updates
      if (path === '/api/updates' && method === 'GET') {
        return await handleGetUpdates(request, env, url);
      }

      // GET /api/stats
      if (path === '/api/stats' && method === 'GET') {
        return await handleGetStats(env);
      }

      // GET /api/health
      if (path === '/api/health' && method === 'GET') {
        return await handleHealth(env);
      }

      // POST /api/refresh  (protected by secret header)
      if (path === '/api/refresh' && method === 'POST') {
        return await handleRefresh(request, env);
      }

      return errorResponse(404, 'Not found');
    } catch (err) {
      console.error('Worker error:', err);
      return errorResponse(500, err.message);
    }
  },

  // ─── Cron trigger (runs every 4 hours via wrangler.toml schedule) ───────────
  async scheduled(event, env, ctx) {
    console.log('Cron triggered at', new Date().toISOString());
    ctx.waitUntil(runScrapeAndStore(env));
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Route handlers
// ─────────────────────────────────────────────────────────────────────────────

async function handleGetUpdates(request, env, url) {
  const cached = await env.EDU_KV.get(KV_UPDATES_KEY, 'json');

  if (!cached) {
    // First run — nothing cached yet, trigger a fresh scrape
    const fresh = await runScrapeAndStore(env);
    return jsonResponse(fresh);
  }

  // Optional urgency filter
  const filterUrgency = url.searchParams.get('urgency');
  const filterSource  = url.searchParams.get('source');

  let items = cached.items || [];

  if (filterUrgency) {
    items = items.filter(i => i.urgency === filterUrgency);
  }
  if (filterSource) {
    items = items.filter(i => i.source.toLowerCase().includes(filterSource.toLowerCase()));
  }

  return jsonResponse({
    ...cached,
    items,
    count: items.length,
  });
}

async function handleGetStats(env) {
  const cached = await env.EDU_KV.get(KV_UPDATES_KEY, 'json');
  if (!cached) return jsonResponse({ urgent: 0, plan: 0, radar: 0, expired: 0, total: 0 });

  const items = cached.items || [];
  const stats = {
    urgent:  items.filter(i => i.urgency === 'urgent').length,
    plan:    items.filter(i => i.urgency === 'plan').length,
    radar:   items.filter(i => i.urgency === 'radar').length,
    expired: items.filter(i => i.urgency === 'expired').length,
    total:   items.length,
    lastSync: cached.lastSync,
  };
  return jsonResponse(stats);
}

async function handleHealth(env) {
  const meta = await env.EDU_KV.get(KV_META_KEY, 'json');
  return jsonResponse({
    status: 'ok',
    lastSync: meta?.timestamp ?? null,
    version: '1.0.0',
  });
}

async function handleRefresh(request, env) {
  // Simple secret-header auth — set REFRESH_SECRET in wrangler secrets
  const secret = request.headers.get('x-refresh-secret');
  if (secret !== env.REFRESH_SECRET) {
    return errorResponse(401, 'Unauthorized');
  }
  const result = await runScrapeAndStore(env);
  return jsonResponse({ ok: true, count: result.count, lastSync: result.lastSync });
}

// ─────────────────────────────────────────────────────────────────────────────
// Core scrape → classify → store pipeline
// ─────────────────────────────────────────────────────────────────────────────

export async function runScrapeAndStore(env) {
  const rawEntries = await fetchAllFeeds();
  console.log(`Fetched ${rawEntries.length} raw entries`);

  const classified = rawEntries.map(entry => classifyEntry(entry));

  // Deduplicate by guid, keep newest
  const seen   = new Map();
  const unique = [];
  for (const item of classified) {
    if (!seen.has(item.guid)) {
      seen.set(item.guid, true);
      unique.push(item);
    }
  }

  // Sort: urgent → plan → radar → expired, then newest first within each
  const order = { urgent: 0, plan: 1, radar: 2, expired: 3 };
  unique.sort((a, b) => {
    const diff = order[a.urgency] - order[b.urgency];
    if (diff !== 0) return diff;
    return new Date(b.pubDate) - new Date(a.pubDate);
  });

  const timestamp = new Date().toISOString();
  const payload   = {
    items:    unique,
    count:    unique.length,
    lastSync: timestamp,
  };

  // Store with 5-hour TTL (so a failed cron doesn't serve stale data forever)
  await env.EDU_KV.put(KV_UPDATES_KEY, JSON.stringify(payload), {
    expirationTtl: 60 * 60 * 5,
  });
  await env.EDU_KV.put(KV_META_KEY, JSON.stringify({ timestamp }), {
    expirationTtl: 60 * 60 * 5,
  });

  console.log(`Stored ${unique.length} classified items`);
  return payload;
}
