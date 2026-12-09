# Grand Scheme on Cloudflare

Your goal planner as an installable app (PWA) on Cloudflare Workers.

- `app/index.html` is the app source. `public/` is what gets deployed: the generated `index.html`, the install manifest, the offline service worker, and icons.
- `src/worker.js` is a small API:
  - `/api/docs` saves your goals in **D1** (Cloudflare's SQLite database) so your phone and laptop share one plan.
  - `/api/ai` calls Claude for "Draft my plan", "Break down with Claude" and the Coach. Your Anthropic API key is stored as a **Cloudflare secret**. It never goes to the browser.
- Every `/api` call needs your **passcode** (the `APP_PASSCODE` secret). You type it once per device, under Goals, then **Edit and add your passcode**.

Everything here fits Cloudflare's free plan for one person. Claude calls are billed to your Anthropic account.

## One-time setup (about 10 minutes)

You need Node.js 20 or newer, a free Cloudflare account, and an Anthropic API key from https://platform.claude.com (Settings, API keys).

```bash
npm install
npx wrangler login                       # opens the browser to sign in to Cloudflare
npx wrangler d1 create grand-scheme      # copy the database_id it prints into wrangler.jsonc
npm run db:init                          # creates the table in your D1 database
npx wrangler secret put ANTHROPIC_API_KEY    # paste your sk-ant-... key when asked
npx wrangler secret put APP_PASSCODE         # choose a long passcode, e.g. 4 random words
npm run deploy                           # prints your URL, like https://grand-scheme.<you>.workers.dev
```

Open the URL on your phone, add your passcode under Goals, then install the app:

- **Android (Chrome):** menu, then **Add to home screen** or **Install app**.
- **iPhone (Safari):** Share, then **Add to Home Screen**.

## Test on your laptop first (optional)

```bash
cp .dev.vars.example .dev.vars           # put a real key and a passcode in it
npm run db:init:local
npm run dev                              # http://localhost:8787
```

## Updating the app

Edit `app/index.html`, run `npm run build`, then `npm run deploy`. For automatic checks, staging and releases from GitHub, see **DEVOPS.md**.

## Safety notes

- Your key and passcode are only in Cloudflare secrets (and `.dev.vars` on your laptop, which git ignores). Never paste them in `wrangler.jsonc` or the code.
- Anyone who has your passcode can read your goals and spend your Claude credit. Use a long one, and change it with `npx wrangler secret put APP_PASSCODE` if it leaks.
- For stronger protection later, put the site behind Cloudflare Access (Zero Trust, free for up to 50 users) so only your email can open it.
- Logs and traces are on (`observability` in `wrangler.jsonc`). See them under Workers, grand-scheme, then Logs.

## Daily reminders (notifications to your phone)

Cloudflare Workers don't sleep: a timer in `wrangler.jsonc` (`triggers.crons`) wakes your Worker every 15 minutes, even when nobody has the app open. When the time you chose arrives, it sends a push notification to your phone. This is free.

One-time setup, after the main deploy:

```bash
node scripts/vapid.mjs        # makes your notification keys and prints three steps
# 1) paste the public key and your site address into wrangler.jsonc ("vars")
# 2) npx wrangler secret put VAPID_PRIVATE_JWK     (paste the private key line)
npm run db:init               # adds the reminders table
npm run deploy
```

Then open the app on your phone, go to **Goals, Reminders**, pick your times and tap **Turn on reminders**. Use **Send a test now** to check it works.

- **Android:** works in Chrome. Installing the app is optional but recommended.
- **iPhone:** you must first add the app to your Home Screen (Safari, Share, Add to Home Screen), open it from there, then turn reminders on. Needs iOS 16.4 or newer.
- The notification says today's focus and counts what is waiting. The evening nudge only appears if tasks are still open.
- Notifications need to be switched on separately on each device you want them on.
