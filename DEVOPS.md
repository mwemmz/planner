# DevOps guide

What runs automatically, and the one-time setup to switch it on.

## The flow

```
change app/index.html  ->  push a branch  ->  open a pull request
        CI runs: build check, 23 tests, Wrangler bundle check (production and staging)
merge to main
        Deploy runs: checks -> staging (migrate DB, deploy, smoke test)
                  -> you approve -> production (backup, migrate DB, deploy, smoke test)
every 15 minutes (Cloudflare timer)
        Worker checks whether a reminder is due and pushes it to your phone
every Sunday
        Backup runs: saves your goals as a .sql file (kept 30 days in the run's Artifacts)
```

## Where things live

| Path | What it is |
|---|---|
| `app/index.html` | The app. **Edit this one.** |
| `public/index.html` | Generated from the app plus install tags. Never edit by hand. Run `npm run build`. |
| `public/sw.js`, `manifest.webmanifest`, `icons/` | Offline support and install details. |
| `src/worker.js` | The server: goals in D1, Claude calls. |
| `migrations/` | Database changes. Add a new numbered file; never edit an applied one. |
| `test/` | Automatic checks. `npm test` |
| `src/reminders.js` | Reminder timing, the notification text and push sending. |
| `scripts/` | `build`, `smoke` (post-deploy check), `backup`, `vapid` (notification keys). |
| `.github/workflows/` | `ci.yml`, `deploy.yml`, `backup.yml`. |

## One-time setup

1. **Put the project on GitHub as a private repository.** It must be private, because backups contain your goals.
2. **Create the staging database and secrets** (a throwaway copy to test on):
   ```bash
   npx wrangler d1 create grand-scheme-staging      # paste the id into wrangler.jsonc under env.staging
   npm run db:init:staging
   npx wrangler secret put ANTHROPIC_API_KEY --env staging
   npx wrangler secret put APP_PASSCODE --env staging
   npm run deploy:staging                            # prints the staging URL
   ```
   Staging uses the cheaper `claude-sonnet-5-5` model (set in `wrangler.jsonc`), so test runs cost less.
3. **Create a Cloudflare API token** for GitHub to deploy with: Cloudflare dashboard, My Profile, API Tokens, Create Token, use the **Edit Cloudflare Workers** template, and add **D1: Edit**. Copy your Account ID from the dashboard's right-hand sidebar.
4. **In GitHub, Settings, Secrets and variables, Actions:**
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - Variables: `STAGING_URL`, `PRODUCTION_URL` (the two workers.dev addresses, no trailing slash)
5. **Settings, Environments:** create `staging` and `production`. On `production`, add yourself under **Required reviewers**, so every release waits for your tap before it touches real data.
6. Commit and push to `main`. Watch the Actions tab.

## Everyday commands

```bash
npm run build        # regenerate public/index.html after editing app/index.html
npm test             # 23 checks, takes about a second
npm run check        # everything CI runs
npm run dev          # local server at http://localhost:8787 (needs .dev.vars)
npm run deploy:staging
npm run deploy       # production, from your laptop (CI normally does this)
npm run db:backup    # saves backups/production-<date>.sql
npm run smoke -- https://your-app.workers.dev
```

## Reminders in production

See the README, "Daily reminders". Staging has its timer turned off so you don't get duplicate notifications. If reminders stop, check the Worker logs for `reminder`, `push_gone` (your phone's address expired: turn reminders on again in the app) or `reminder_error` lines.

## Rolling back

- **Bad release:** in the Cloudflare dashboard, Workers, grand-scheme, Deployments, pick the previous version and choose **Rollback**. Or `npx wrangler rollback`.
- **Bad data:** restore a backup with `npx wrangler d1 execute grand-scheme --remote --file backups/<file>.sql`. Back up first; this replaces rows with the same ids.
- The release pipeline takes a backup right before each production deploy (download it from that run's Artifacts).

## Watching it

Logs and traces are on. Dashboard, Workers, grand-scheme, **Logs**. Each Claude call writes one line with the model and token counts, so you can see what it costs. Add an alert in the dashboard (Notifications) for Worker errors if you want an email when something breaks.

## Security checklist

- Secrets live only in Cloudflare and GitHub secrets, never in files. CI fails if a key-shaped string appears in the app or worker.
- Use a long invite code (4 random words). It is what lets people create accounts. Change it with `npx wrangler secret put APP_PASSCODE`.
- Keep the repository private. Turn on GitHub's secret scanning.
- For stronger access control later, put the site behind Cloudflare Access (free for up to 50 people) so only your email can open it.
- Dependabot opens weekly update pull requests. CI must pass before you merge them.
