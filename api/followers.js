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

// 1. Web profile JSON
async function fromWebJson(handle) {
  for (const host of ['https://www.instagram.com', 'https://i.instagram.com']) {
    const r = await get(`${host}/api/v1/users/web_profile_info/?username=${handle}`, {
      'User-Agent': UA,
      'x-ig-app-id': APP_ID,
      Accept: 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: `https://www.instagram.com/${handle}/`,
    }).catch(() => null);
    if (!r) continue;
    if (r.status === 404) return { notFound: true };
    if (!r.ok) continue;
    const j = await r.json().catch(() => null);
    const u = j && j.data && j.data.user;
    if (u === null) return { notFound: true };
    const n = u && u.edge_followed_by && u.edge_followed_by.count;
    if (Number.isFinite(n)) {
      return { handle: u.username || handle, name: u.full_name || '', followers: n, avatar: u.profile_pic_url_hd || u.profile_pic_url || '', via: 'web_json' };
    }
  }
  return null;
}

// 2. Public profile page
async function fromHtml(handle) {
  const r = await get(`https://www.instagram.com/${handle}/`, {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml',
    'Accept-Language': 'en-US,en;q=0.9',
  }).catch(() => null);
  if (!r) return null;
  if (r.status === 404) return { notFound: true };
  if (!r.ok) return null;
  const html = await r.text();

  // Exact count, when the page embeds its JSON
  let exact = null;
  const em = html.match(/"edge_followed_by"\s*:\s*\{\s*"count"\s*:\s*(\d+)/) || html.match(/"follower_count"\s*:\s*(\d+)/);
  if (em) exact = parseInt(em[1], 10);

  // og:description: "12.4K Followers, 310 Following, 1,024 Posts - See Instagram photos and videos from Name (@handle)"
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
  return { handle, name: nm ? decode(nm[1]).trim() : '', followers, avatar: img ? decode(img[1]) : '', via: Number.isFinite(exact) ? 'html_json' : 'og_meta' };
}

// 3. Graph API (creator and business accounts)
async function fromGraph(handle) {
  const { IG_USER_ID, IG_ACCESS_TOKEN, GRAPH_VERSION = 'v23.0' } = process.env;
  if (!IG_USER_ID || !IG_ACCESS_TOKEN) return null;
  const fields = `business_discovery.username(${handle}){username,name,followers_count,profile_picture_url}`;
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${IG_USER_ID}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(IG_ACCESS_TOKEN)}`;
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) return null;
  const bd = ((await r.json().catch(() => null)) || {}).business_discovery;
  if (!bd || !Number.isFinite(bd.followers_count)) return null;
  return { handle: bd.username || handle, name: bd.name || '', followers: bd.followers_count, avatar: bd.profile_picture_url || '', via: 'graph' };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const handle = String((req.query && req.query.handle) || '').trim().replace(/^@/, '').toLowerCase();
  if (!HANDLE.test(handle)) return res.status(400).json({ error: 'bad_handle' });

  let notFound = false;
  for (const step of [fromWebJson, fromHtml, fromGraph]) {
    let out = null;
    try { out = await step(handle); } catch (e) { out = null; }
    if (out && out.notFound) { notFound = true; continue; }
    if (out && Number.isFinite(out.followers)) {
      res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
      return res.status(200).json(out);
    }
  }
  return res.status(notFound ? 404 : 502).json({ error: notFound ? 'not_found' : 'lookup_failed' });
}
