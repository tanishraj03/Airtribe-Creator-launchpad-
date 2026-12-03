# Creator Launchpad site

A one-page site (`index.html`) plus two Vercel serverless functions:

- `api/followers.js` reads a creator's follower count from their Instagram profile link.
- `api/signup.js` saves waitlist sign-ups and applications to a Google Sheet.

## Deploy

1. Put this folder in a GitHub repo and import it into Vercel (no build step needed).
2. Add the environment variables below in Vercel → Project → Settings → Environment Variables, then redeploy.

## Follower auto-detect

`api/followers.js` reads the follower count from the profile link with no setup. It tries, in order:

1. Instagram's web profile JSON (the request instagram.com itself makes), which gives the exact count, name and photo.
2. The public profile page: the `og:description` tag ("12.4K Followers, …") or the count embedded in the page.
3. The Instagram Graph API, only if `IG_USER_ID` and `IG_ACCESS_TOKEN` are set (creator and business accounts).

Instagram often blocks requests from cloud servers. If lookups fail after deploying, route steps 1–2 through a scraping proxy:

| Variable | What it is |
|---|---|
| `FETCH_VIA` | Optional. A proxy URL with `{url}` in it, e.g. `https://api.scraperapi.com/?api_key=KEY&url={url}` |
| `IG_USER_ID`, `IG_ACCESS_TOKEN` | Optional. Graph API fallback (Meta app with `instagram_basic`, `pages_show_list`) |

Results are cached for 6 hours at Vercel's edge. Test after deploying: `https://<your-site>/api/followers?handle=airtribe.live`

Prices are never shown until a profile has been read. If Instagram can't be reached, the creator can retry, or enter the count themselves; those rows are marked `self-reported`.

Note: steps 1–2 read public pages without Meta's API, which Instagram's terms don't allow. Use the Graph API route if that matters.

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
