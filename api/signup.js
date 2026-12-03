// POST /api/signup  { handle, followers, source, tier, email, at }
// Forwards each waitlist sign-up or application to a Google Sheet (via a Google
// Apps Script web app) or any other webhook.
//
// Environment variable:
//   SIGNUP_WEBHOOK_URL  The Apps Script web app URL (see README.md)

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const b = typeof req.body === 'string' ? safeParse(req.body) : req.body || {};

  const email = String(b.email || '').trim();
  const handle = String(b.handle || '').trim().toLowerCase();
  const followers = Number(b.followers);
  const tier = ['waitlist', 'mid', 'top'].includes(b.tier) ? b.tier : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[a-z0-9._]{1,30}$/.test(handle) || !Number.isFinite(followers) || !tier) {
    return res.status(400).json({ error: 'bad_input' });
  }

  const { SIGNUP_WEBHOOK_URL } = process.env;
  if (!SIGNUP_WEBHOOK_URL) return res.status(503).json({ error: 'not_configured' });

  const row = {
    at: new Date().toISOString(),
    handle,
    followers: Math.round(followers),
    source: b.source === 'instagram' ? 'instagram' : 'self-reported',
    tier,
    email,
  };
  try {
    const r = await fetch(SIGNUP_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row) });
    if (!r.ok) throw new Error('webhook');
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(502).json({ error: 'save_failed' });
  }
}

function safeParse(s) {
  try { return JSON.parse(s); } catch (e) { return {}; }
}
