# Creator Launchpad site

A one-page site (`index.html`) plus two Vercel serverless functions:

- `api/followers.js` reads a creator's follower count from their Instagram profile link.
- `api/signup.js` saves waitlist sign-ups and applications to a Google Sheet.

## Deploy

1. Put this folder in a GitHub repo and import it into Vercel (no build step needed).
2. Add the environment variables below in Vercel → Project → Settings → Environment Variables, then redeploy.

## Follower auto-detect

Instagram shows a login wall to every request coming from a server, so the site can only read follower counts once it has a way in. Set **one** of these in Vercel → Settings → Environment Variables, then redeploy.

**Option A: Instagram Graph API (official, recommended).** Reads any creator or business account, which covers creators with 30K+ followers.

| Variable | What it is |
|---|---|
| `IG_USER_ID` | ID of an Instagram professional account you own, linked to a Facebook Page |
| `IG_ACCESS_TOKEN` | Long-lived token from a Meta app with `instagram_basic` and `pages_show_list` |

1. developers.facebook.com → Create app → type "Business".
2. Switch your Instagram account to Creator or Business and link it to a Facebook Page.
3. In Graph API Explorer, pick your app, add `instagram_basic` and `pages_show_list`, generate a token, then exchange it for a long-lived one (Access Token Debugger → Extend).
4. Call `me/accounts?fields=instagram_business_account` in the Explorer. That ID is `IG_USER_ID`.

**Option B: Apify (quickest, no Meta setup).** Sign up at apify.com (free plan includes monthly credit), copy your API token from Settings → API & Integrations, and set it as `APIFY_TOKEN`. It reads any public profile through Apify's Instagram Profile Scraper; each lookup takes 5–15 seconds and uses a fraction of a cent of credit. Results are cached for 6 hours.

**Option C: a logged-in session (unofficial, usually blocked).** Set `IG_SESSIONID` to the `sessionid` cookie of a logged-in Instagram account (Chrome → DevTools → Application → Cookies → instagram.com). This also reads personal accounts. It breaks Instagram's terms and the account can get flagged, so use a spare account, not your own.

Test after deploying: `https://<your-site>/api/followers?handle=natgeo&debug=1` shows what each step got.

Prices are never shown until a profile has been read. If a read fails, the creator can retry or enter the count; those rows are marked `self-reported`.

## Saving sign-ups to a Google Sheet

1. Create a Sheet with headers: `at, handle, followers, source, tier, email`.
2. Extensions → Apps Script, paste this, then Deploy → New deployment → Web app (execute as you, access: anyone):

```js
function doPost(e) {
  const d = JSON.parse(e.postData.contents);
  SpreadsheetApp.getActiveSheet().appendRow([d.at, d.handle, d.followers, d.source, d.tier, d.email]);
  return ContentService.createTextOutput('ok');
}
```

3. Set the web app URL as `SIGNUP_WEBHOOK_URL` in Vercel.

`source` says whether the follower count came from Instagram or was typed in by the creator, so the team knows which ones to verify.
