// GET /api/followers?handle=<instagram handle>
// -> 200 { handle, name, followers, avatar, via }
//
// Reads a public Instagram profile's follower count. It tries, in order:
//   1. Instagram's web profile JSON (the same call instagram.com makes in the browser)
//   2. The public profile page: the og:description meta tag ("12.4K Followers, …")
//      and any follower count embedded in the page's JSON
//   3. The Instagram Graph API (Business Discovery), if IG_USER_ID and IG_ACCESS_TOKEN are set
//
// Instagram often refuses requests from cloud/datacenter IPs. If that happens on your host,
// set FETCH_VIA to a scraping proxy URL template containing {url}, for example
//   https://api.scraperapi.com/?api_key=YOUR_KEY&url={url}
// and steps 1–2 are sent through it.

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const APP_ID = '936619743392459'; // Instagram web app id, sent by instagram.com itself
const HANDLE = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/;

function via(url) {
  const t = process.env.FETCH_VIA;
  return t ? t.replace('{url}', encodeURIComponent(url)) : url;
}

async function get(url, headers, ms = 6000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(via(url), { headers, signal: ctl.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

// "12,345" · "12.4K" · "1.2M" · "3.4 lakh" -> integer
export function toNumber(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/,/g, '').replace(/\s+/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|m|b|lakh|lac|l|cr|crore)?$/);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9, lakh: 1e5, lac: 1e5, l: 1e5, cr: 1e7, crore: 1e7 }[m[2]] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}

const decode = (s) => String(s || '')
  .replace(/&#064;/g, '@').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));

const MOBILE_UA = 'Instagram 219.0.0.12.117 Android (31/12; 480dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 346138365)';
const notes = [];
let DEBUG = false;
const note = (step, status, extra) => notes.push({ step, status, ...(extra || {}) });

// 1. Web profile JSON (desktop web headers, then the mobile app's headers)
async function fromWebJson(handle) {
  const tries = [
    ['www', `https://www.instagram.com/api/v1/users/web_profile_info/?username=${handle}`, { 'User-Agent': UA, 'x-ig-app-id': APP_ID, 'X-Requested-With': 'XMLHttpRequest', Referer: `https://www.instagram.com/${handle}/` }],
    ['mobile', `https://i.instagram.com/api/v1/users/web_profile_info/?username=${handle}`, { 'User-Agent': MOBILE_UA, 'x-ig-app-id': '567067343352427' }],
  ];
  for (const [name, url, h] of tries) {
    const r = await get(url, { Accept: 'application/json', 'Accept-Language': 'en-US,en;q=0.9', ...h }).catch((e) => ({ status: 'error:' + e.name }));
    if (!r.ok) { note('json_' + name, r.status); continue; }
    const j = await r.json().catch(() => null);
    const u = j && j.data && j.data.user;
    const n = u && u.edge_followed_by && u.edge_followed_by.count;
    note('json_' + name, r.status, { parsed: Number.isFinite(n) });
    if (Number.isFinite(n)) {
      return { handle: u.username || handle, name: u.full_name || '', followers: n, avatar: u.profile_pic_url_hd || u.profile_pic_url || '', via: 'web_json_' + name };
    }
  }
  return null;
}

function peek(t) {
  if (!DEBUG) return {};
  const metas = (t.match(/<meta[^>]+(?:description|og:title)[^>]*>/gi) || []).slice(0, 4).map((m) => m.slice(0, 220));
  const hits = [];
  const re = /follower/gi; let m;
  while ((m = re.exec(t)) && hits.length < 6) hits.push(t.slice(Math.max(0, m.index - 90), m.index + 60).replace(/\s+/g, ' '));
  return { title: (t.match(/<title[^>]*>([^<]{0,140})/i) || [])[1], metas, hits };
}

function parseMetaText(handle, html) {
  let exact = null;
  const em = html.match(/"edge_followed_by"\s*:\s*\{\s*"count"\s*:\s*(\d+)/) || html.match(/"follower_count"\s*:\s*(\d+)/);
  if (em) exact = parseInt(em[1], 10);
  const meta = html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i)
    || html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
  const desc = meta ? decode(meta[1]) : '';
  const fm = desc.match(/([\d.,]+\s*(?:k|m|b|lakh|cr)?)\s+followers/i);
  const approx = fm ? toNumber(fm[1]) : null;
  const followers = Number.isFinite(exact) ? exact : approx;
  if (!Number.isFinite(followers)) return null;
  const nm = desc.match(/from\s+(.+?)\s+\(@/i) || html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"'(•]+)/i);
  const img = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  return { handle, name: nm ? decode(nm[1]).trim() : '', followers, avatar: img ? decode(img[1]) : '' };
}

// 2. Public profile page (desktop, then a link-preview crawler user agent, which Instagram serves meta tags to)
async function fromHtml(handle) {
  for (const [name, ua] of [['desktop', UA], ['crawler', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)']]) {
    const r = await get(`https://www.instagram.com/${handle}/`, { 'User-Agent': ua, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' }).catch((e) => ({ status: 'error:' + e.name }));
    if (!r.ok) { note('html_' + name, r.status); continue; }
    const html = await r.text();
    const out = parseMetaText(handle, html);
    note('html_' + name, r.status, { parsed: !!out, len: html.length, ...peek(html) });
    if (out) return { ...out, via: 'html_' + name };
  }
  return null;
}

// 3. Jina Reader, a public page-reading service that fetches the profile from its own servers
async function fromReader(handle) {
  const headers = { Accept: 'text/plain', 'X-Return-Format': 'html', 'X-With-Generated-Alt': 'false' };
  if (process.env.JINA_API_KEY) headers.Authorization = 'Bearer ' + process.env.JINA_API_KEY;
  const r = await fetch(`https://r.jina.ai/https://www.instagram.com/${handle}/`, { headers, signal: AbortSignal.timeout(15000) }).catch((e) => ({ status: 'error:' + e.name }));
  if (!r.ok) { note('reader', r.status); return null; }
  const body = await r.text();
  let out = parseMetaText(handle, body);
  if (!out) {
    const fm = body.match(/([\d.,]+\s*[KkMm]?)\s+Followers/);
    const n = fm ? toNumber(fm[1]) : null;
    if (Number.isFinite(n)) {
      const nm = body.match(/Title:\s*(.+?)\s*\(@/) || body.match(/<title>\s*([^<(]+?)\s*\(@/i);
      out = { handle, name: nm ? decode(nm[1]).trim() : '', followers: n, avatar: '' };
    }
  }
  note('reader', r.status, { parsed: !!out, len: body.length, ...peek(body) });
  return out ? { ...out, via: 'reader' } : null;
}

// 4. Graph API (creator and business accounts)
async function fromGraph(handle) {
  const { IG_USER_ID, IG_ACCESS_TOKEN, GRAPH_VERSION = 'v23.0' } = process.env;
  if (!IG_USER_ID || !IG_ACCESS_TOKEN) { note('graph', 'not_configured'); return null; }
  const fields = `business_discovery.username(${handle}){username,name,followers_count,profile_picture_url}`;
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${IG_USER_ID}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(IG_ACCESS_TOKEN)}`;
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) { note('graph', r ? r.status : 'error'); return null; }
  const bd = ((await r.json().catch(() => null)) || {}).business_discovery;
  note('graph', r.status, { parsed: !!bd });
  if (!bd || !Number.isFinite(bd.followers_count)) return null;
  return { handle: bd.username || handle, name: bd.name || '', followers: bd.followers_count, avatar: bd.profile_picture_url || '', via: 'graph' };
}

export default async function handler(req, res) {
  notes.length = 0;
  res.setHeader('Content-Type', 'application/json');
  const handle = String((req.query && req.query.handle) || '').trim().replace(/^@/, '').toLowerCase();
  if (!HANDLE.test(handle)) return res.status(400).json({ error: 'bad_handle' });
  const debug = req.query && req.query.debug === '1';
  DEBUG = debug;

  for (const step of [fromWebJson, fromHtml, fromGraph, fromReader]) {
    let out = null;
    try { out = await step(handle); } catch (e) { note(step.name, 'threw:' + e.message); }
    if (out && Number.isFinite(out.followers)) {
      if (!debug) res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
      return res.status(200).json(debug ? { ...out, notes } : out);
    }
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(502).json(debug ? { error: 'lookup_failed', notes } : { error: 'lookup_failed' });
}
