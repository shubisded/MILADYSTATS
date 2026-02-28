# X Keyword Counter (Playwright, Count-Only)

Count-only bot using Playwright and your logged-in X session.

## Setup

```powershell
npm install
npx playwright install chromium
```

## Configure

Edit `config.json`:

- `keywords`: comma-separated words/phrases
- `duration-hours`: lookback window from runtime (`24` = last 24h)
- `lang`: optional, keep empty for token-like terms
- `max-tweets`: scan cap (`0` = no cap)
- `enable-leaderboard`: `true` to include top usernames
- `leaderboard-size`: top N users for overall leaderboard
- `post-on-run`: `true` to auto-post stats tweet after run
- `headless`: `false` for first run/login
- `user-data-dir`: persistent browser profile folder
- `browser-channel`: `chrome` (recommended) or `msedge`
- `cookies-file`: optional path to exported X cookies JSON (recommended if login flow fails)
- `scroll-delay-ms`: delay between scrolls
- `max-no-new-rounds`: stop after no new tweets for N rounds
- `max-scrolls`: hard loop cap

## Run

```powershell
npm install
npm start
```

On first run, Chromium opens. Log in to X in that window. Session persists in `user-data-dir`.
If X shows a Retry/Try again screen, the bot now auto-clicks retry and reloads.
If it still fails, keep `headless: false`, complete login/challenges manually, then rerun.

If login screen loops, use cookie auth:
1. In normal browser, log into X.
2. Export cookies for `x.com` as JSON (extension like "Cookie-Editor").
3. Set `cookies-file` to that JSON path in `config.json`.
4. Run `npm start`.

## Output

One JSON object with:

- `tweets_scanned`
- `total_mentions`
- `keyword_totals`
- `leaderboard` (only when enabled)
- `window_start` / `window_end`
- `search_url`
- `posted_via_playwright` (when posting enabled)

No raw tweets are stored.

## GitHub Safety

- Do not commit `.env`, `x-cookies.json`, or `.playwright-profile`.
- This repo includes `.gitignore` to block those files by default.
- If a secret was ever committed, rotate it and purge git history before publishing.

When `post-on-run` is enabled, posting also uses Playwright session/cookies.
