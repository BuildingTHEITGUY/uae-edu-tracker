/**
 * feeds.js — UAE Education RSS/Atom sources + fetcher
 *
 * All sources are free public feeds — no auth required.
 * Add or remove sources here; the classifier handles the rest.
 */

export const SOURCES = [
  // ── UAE Ministry of Education (MoE) ───────────────────────────────────────
  // MoE's dedicated RSS endpoint appears retired (404), but their RSS viewer page
  // still lists the latest items (HTML). We parse it as a link list.
  {
    id:       'moe',
    name:     'Ministry of Education (MoE)',
    url:      'https://www.moe.gov.ae/En/eParticipation/Pages/RSSViewer.aspx',
    type:     'html_list',
    include:  /\/En\/MediaCenter\/News\/Pages\/.+\.aspx/i,
    category: 'Policy',
    tags:     ['MoE', 'Policy', 'National'],
    prof:     ['all'],
  },

  // ── KHDA (Knowledge & Human Development Authority — Dubai) ─────────────────
  {
    id:       'khda',
    name:     'KHDA',
    // KHDA RSS endpoints are often retired; fall back to their news listing (HTML).
    url:      'https://web.khda.gov.ae/en/About-Us/News',
    type:     'html_list',
    // Their site structure changes; include anything under /About-Us/News
    include:  /\/en\/About-Us\/News\//i,
    category: 'Regulation',
    tags:     ['KHDA', 'Dubai', 'Inspection'],
    prof:     ['khda', 'k12'],
  },

  // ── UAE Government Portal — Education ─────────────────────────────────────
  {
    id:       'uaegov_edu',
    name:     'UAE Government Portal',
    // RSS endpoint currently 404; parse the education landing page as HTML list.
    url:      'https://u.ae/en/information-and-services/education',
    type:     'html_list',
    include:  /\/en\/information-and-services\/education\//i,
    category: 'Policy',
    tags:     ['UAE Gov', 'National'],
    prof:     ['all'],
  },

  // ── ADEK / Abu Dhabi education news (AD Media Office) ─────────────────────
  {
    id:       'admo_edu',
    name:     'Abu Dhabi Media Office — Education',
    url:      'https://mediaoffice.abudhabi/en/education/',
    type:     'html_list',
    include:  /\/en\/education\/[a-z0-9-]+\/?$/i,
    category: 'Regulation',
    tags:     ['ADEK', 'Abu Dhabi', 'Policy'],
    prof:     ['all'],
  },

  // ── Commission for Academic Accreditation (CAA) ───────────────────────────
  // CAA publishes regulatory updates via Circulars and News pages (no stable RSS found).
  {
    id:       'caa_circulars',
    name:     'Commission for Academic Accreditation (CAA) — Circulars',
    url:      'https://www.caa.ae/Pages/Guidelines/Circulars.aspx',
    // SharePoint list pages often render items client-side; fall back to listfeed RSS.
    type:     'sharepoint_list',
    category: 'Regulation',
    tags:     ['CAA', 'Accreditation', 'Higher Education', 'Policy'],
    prof:     ['federal', 'private'],
  },
  {
    id:       'caa_news',
    name:     'Commission for Academic Accreditation (CAA) — News',
    url:      'https://caa.ae/MediaCenter/Pages/News/All.aspx',
    type:     'sharepoint_list',
    category: 'Regulation',
    tags:     ['CAA', 'Accreditation', 'Higher Education'],
    prof:     ['federal', 'private'],
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Fetch + parse all feeds in parallel, with per-feed error isolation
// ─────────────────────────────────────────────────────────────────────────────

export async function fetchAllFeeds() {
  const results = await Promise.allSettled(
    SOURCES.map(source => fetchFeed(source))
  );

  const entries = [];
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const source = SOURCES[i];
    if (result.status === 'fulfilled') {
      entries.push(...result.value);
      console.log(`✓ ${source.id}: ${result.value.length} entries`);
    } else {
      console.warn(`✗ ${source.id}: ${result.reason?.message}`);
    }
  }

  return entries;
}

// ─────────────────────────────────────────────────────────────────────────────
// Fetch a single feed with 8-second timeout
// ─────────────────────────────────────────────────────────────────────────────

async function fetchFeed(source) {
  const controller = new AbortController();
  const timer      = setTimeout(() => controller.abort(), 8000);

  let text;
  try {
    const res = await fetch(source.url, {
      signal:  controller.signal,
      headers: {
        // Some publishers block unknown clients; mimic a standard browser UA.
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*',
      },
      cf:      { cacheEverything: true, cacheTtl: 3600 }, // Cloudflare edge cache 1h
    });
    clearTimeout(timer);

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }

  const entries = await parseByType(text, source);
  if (entries.length === 0) {
    // SharePoint list pages frequently render items client-side.
    if (source.type === 'sharepoint_list') {
      const listFeedUrl =
        extractSharePointListFeedUrl(text, source.url) ||
        extractSharePointListFeedLink(text, source.url);
      if (listFeedUrl) {
        try {
          const res2 = await fetch(listFeedUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Accept': 'application/rss+xml, application/xml, text/xml, */*',
            },
            cf: { cacheEverything: true, cacheTtl: 3600 },
          });
          if (res2.ok) {
            const xml2 = await res2.text();
            const entries2 = parseXML(xml2, source);
            if (entries2.length > 0) return entries2;
          }
        } catch {
          // fall through to warning below
        }
      }
    }

    const snippet = text.slice(0, 300).replace(/\s+/g, ' ').trim();
    console.warn(`⚠ ${source.id}: fetched OK but parsed 0 entries. Snippet: ${snippet}`);
  }
  return entries;
}

async function parseByType(text, source) {
  if (source.type === 'html_list' || source.type === 'sharepoint_list') {
    return parseHtmlList(text, source);
  }
  return parseXML(text, source);
}

function extractSharePointListFeedUrl(html, pageUrl) {
  // Try to extract a SharePoint list GUID and build listfeed.aspx URL.
  // Common patterns include "listId":"{GUID}" or ListId="{GUID}".
  const idMatch =
    html.match(/listId["']?\s*[:=]\s*["'](\{[0-9a-fA-F-]{36}\})["']/i) ||
    html.match(/ListId["']?\s*[:=]\s*["'](\{[0-9a-fA-F-]{36}\})["']/i);
  const listId = idMatch?.[1];
  if (!listId) return null;

  try {
    const u = new URL(pageUrl);
    // Works for most SharePoint sites:
    // https://host/_layouts/15/listfeed.aspx?List={GUID}
    return `${u.origin}/_layouts/15/listfeed.aspx?List=${encodeURIComponent(listId)}`;
  } catch {
    return null;
  }
}

function extractSharePointListFeedLink(html, pageUrl) {
  // Some SharePoint pages include a direct RSS link to listfeed.aspx.
  // Try to capture it and normalize to an absolute URL.
  const m = html.match(/(["'])([^"']*listfeed\.aspx\?List=[^"']+)\1/i);
  const href = m?.[2];
  if (!href) return null;
  try {
    return new URL(href, pageUrl).toString();
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Basic HTML list parser (fallback for sites without RSS)
// ─────────────────────────────────────────────────────────────────────────────

function parseHtmlList(html, source) {
  // Extract anchors. Keep it intentionally simple/robust: many of these sites are CMS pages.
  const anchors = [];
  const aRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html)) !== null) {
    const href = (m[1] || '').trim();
    const text = cleanText(m[2] || '');
    if (!href || !text) continue;
    if (text.length < 12) continue; // ignore nav items
    anchors.push({ href, text });
  }

  const normalizeUrl = (href) => {
    try {
      return new URL(href, source.url).toString();
    } catch {
      return null;
    }
  };

  const items = [];
  const seen = new Set();
  for (const a of anchors) {
    const link = normalizeUrl(a.href);
    if (!link) continue;
    if (seen.has(link)) continue;
    seen.add(link);

    // Heuristics: keep only same-site links and likely article pages.
    const stripWww = (h) => (h || '').toLowerCase().replace(/^www\./, '');
    const linkHost = stripWww(new URL(link).host);
    const srcHost  = stripWww(new URL(source.url).host);
    const hostOk = linkHost === srcHost || linkHost.endsWith(`.${srcHost}`) || srcHost.endsWith(`.${linkHost}`);
    if (!hostOk) continue;
    if (/[{}]/.test(link)) continue;
    if (link.endsWith('#')) continue;
    if (source.include && !source.include.test(link)) continue;
    if (source.exclude && source.exclude.test(link)) continue;

    const badTitles = [
      'turn on more accessible mode',
      'turn off more accessible mode',
      'related links',
      'media center',
      'home',
      'view all',
      'read more',
    ];
    if (badTitles.includes(a.text.toLowerCase())) continue;

    items.push({
      guid: link,
      title: a.text,
      description: '',
      link,
      pubDate: new Date().toISOString(),
      sourceId: source.id,
      sourceName: source.name,
      category: source.category,
      tags: [...source.tags],
      prof: source.prof,
    });
  }

  // Limit per-source to avoid massive nav extraction
  return items.slice(0, 40);
}

// ─────────────────────────────────────────────────────────────────────────────
// Lightweight RSS/Atom XML parser (no DOM parser in Workers)
// ─────────────────────────────────────────────────────────────────────────────

function parseXML(xml, source) {
  const entries = [];

  // Handle both RSS <item> and Atom <entry>
  const itemPattern = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;

  while ((match = itemPattern.exec(xml)) !== null) {
    const block = match[1];

    const title   = extractTag(block, 'title');
    const link    = extractTag(block, 'link') || extractAttr(block, 'link', 'href');
    const desc    = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
    const pubDate = extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated') || new Date().toISOString();
    const guid    = extractTag(block, 'guid') || extractTag(block, 'id') || link || title;

    if (!title || !link) continue;

    entries.push({
      guid:        cleanText(guid),
      title:       cleanText(title),
      description: cleanText(desc || ''),
      link:        cleanText(link),
      pubDate:     parseDate(pubDate),
      sourceId:    source.id,
      sourceName:  source.name,
      category:    source.category,
      tags:        [...source.tags],
      prof:        source.prof,
    });
  }

  return entries;
}

// ─────────────────────────────────────────────────────────────────────────────
// XML helpers
// ─────────────────────────────────────────────────────────────────────────────

function extractTag(xml, tag) {
  // Handles <tag>value</tag> and <tag><![CDATA[value]]></tag>
  const re = new RegExp(`<${tag}[^>]*>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*<\\/${tag}>`, 'i');
  const m  = xml.match(re);
  return m ? m[1].trim() : null;
}

function extractAttr(xml, tag, attr) {
  const re = new RegExp(`<${tag}[^>]*${attr}=["']([^"']+)["']`, 'i');
  const m  = xml.match(re);
  return m ? m[1].trim() : null;
}

function cleanText(str) {
  return str
    .replace(/<[^>]+>/g, '')           // strip HTML tags
    .replace(/&amp;/g,  '&')
    .replace(/&lt;/g,   '<')
    .replace(/&gt;/g,   '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g,  "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g,    ' ')
    .trim();
}

function parseDate(str) {
  const d = new Date(str);
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
