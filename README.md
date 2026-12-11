# Grand Scheme on Cloudflare

Your goal planner as an installable app (PWA) on Cloudflare Workers.

- `app/index.html` is the app source. `public/` is what gets deployed: the generated `index.html`, the install manifest, the offline service worker, and icons.
- `src/worker.js` is a small API:
  - `/api/docs` saves your goals in **D1** (Cloudflare's SQLite database) so your phone and laptop share one plan.
  - `/api/ai` calls Claude for "Draft my plan", "Break down with Claude" and the Coach. Your Anthropic API key is stored as a **Cloudflare secret**. It never goes to the browser.
- Every `/api` call needs a **login**. People sign up with an email and password, and each person sees only their own goals and reminders. Sign-up is open for now because the app is in private beta. **Before you share the link, or once you add `ANTHROPIC_API_KEY`, add an invite check or a daily limit per account**, otherwise anyone who finds the link can make an account and spend your Claude credit.

Everything here fits Cloudflare's free plan for one person. Claude calls are billed to your Anthropic account.

## One-time setup (about 10 minutes)

You need Node.js 20 or newer, a free Cloudflare account, and an Anthropic API key from https://platform.claude.com (Settings, API keys).

```bash
npm install
npx wrangler login                       # opens the browser to sign in to Cloudflare
npx wrangler d1 create grand-scheme      # copy the database_id it prints into wrangler.jsonc
npm run db:init                          # creates the table in your D1 database
npx wrangler secret put ANTHROPIC_API_KEY    # paste your sk-ant-... key when asked
npm run deploy                           # prints your URL, like https://grand-scheme.<you>.workers.dev
```

Open the URL on your phone, create your account, then install the app:

- **Android (Chrome):** menu, then **Add to home screen** or **Install app**.
- **iPhone (Safari):** Share, then **Add to Home Screen**.

## Test on your laptop first (optional)

```bash
cp .dev.vars.example .dev.vars           # put a real key in it
npm run db:init:local
npm run dev                              # http://localhost:8787
```

## Updating the app

Edit `app/index.html`, run `npm run build`, then `npm run deploy`. For automatic checks, staging and releases from GitHub, see **DEVOPS.md**.

## Safety notes

- Your key is only in Cloudflare secrets (and `.dev.vars` on your laptop, which git ignores). Never paste them in `wrangler.jsonc` or the code.
- Right now anyone with the link can create an account (see Accounts above). Once you add a key, close that first.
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

## Accounts

- Passwords are stored as salted PBKDF2-SHA256 hashes. Login tokens are random and only their hash is stored. A login lasts 60 days and renews while you use the app.
- Five wrong passwords lock that account for 15 minutes.
- Changing your password logs out your other devices.
- Goals saved before accounts existed are given to the first account created.
- There is no password reset by email yet. If someone forgets theirs, delete their row in the `users` table (`wrangler d1 execute grand-scheme --remote --command "DELETE FROM users WHERE email='...'"`) and they can sign up again, but their goals stay under the old id.

## Your own AI key (Settings gear)

Tap the gear, then **AI key**. Pick a provider (Claude, OpenAI, Gemini, or **Other** for any OpenAI-compatible service such as OpenRouter, Groq, Together, Mistral or DeepSeek), check the model name, and paste your key. For Other, also type the provider's web address (https only, usually ending in /v1). It is checked with the provider, encrypted (AES-256-GCM) and stored per account. The app can save or remove it but can never read it back; only the last 4 characters are shown. The Scheme (the app's assistant) uses your key first, then the server's `ANTHROPIC_API_KEY` if one is set.

One-time setup: add a secret named `SETTINGS_KEY` (any random text, 30 or more characters) to the Worker. It is the lock for the stored keys. If you change it, saved keys can no longer be read and must be saved again.

Only the Claude path has been tested against the real service. OpenAI and Gemini are tested against stand-ins, and their default model names may need changing in the Model box.

## Guided planning

Creating a goal starts a short guided flow: the Scheme writes questions for that goal (including which certifications you hold or need), you set the target date and hours a week in the same form, and it then drafts a path back from the date, with certifications as dated milestones.

## Front-end parts (React)

`app/index.html` is still the whole app. The React parts live in `app/islands/` (week planner with drag and drop using dnd-kit, pace chart using Recharts, motion using Motion) and are built by `vite build` into `public/islands/` (not committed; `npm run build` does both steps). The page only loads them on the hosted site, and only the chart or planner code a screen needs.
