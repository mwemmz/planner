# DevOps guide

What runs automatically, and the one-time setup to switch it on.

## The flow

```
change app/index.html  ->  push a branch  ->  open a pull request
        CI runs: build check, tests, Wrangler bundle check (production and staging)
merge to main
        Deploy runs: checks -> (staging, only if you switch it on)
                  -> preflight -> build -> backup -> migrate DB -> deploy -> smoke test
every 15 minutes (Cloudflare timer)
        Worker checks whether a reminder is due and pushes it to your phone
every Sunday
        Backup runs: saves your goals as a .sql file (kept 30 days in the run's Artifacts)
```

The deploy builds the React parts (`npm run build`) itself, because `public/islands/` is not committed.
Only the Deploy workflow should deploy. If the Cloudflare dashboard has this repo connected under Workers Builds, disconnect it.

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
| `scripts/` | `build`, `preflight` (settings check), `smoke` (post-deploy check), `backup`, `vapid` (notification keys). |
| `.github/workflows/` | `ci.yml`, `deploy.yml`, `backup.yml`. |

## One-time setup (production only: about 10 minutes)

1. **Keep the repository private.** Backups contain your goals.
2. **Create the database** and paste its id into `wrangler.jsonc` (the `database_id` line):
   ```bash
   npx wrangler d1 create grand-scheme
   ```
   Then run `npm run preflight`. It says OK or tells you what is still a placeholder.
3. **Create a Cloudflare API token:** dashboard, My Profile, API Tokens, Create Token, the **Edit Cloudflare Workers** template, and add **D1: Edit**. Copy your Account ID from the dashboard sidebar.
4. **GitHub, Settings, Secrets and variables, Actions:**
   - Secrets (required): `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - Secret (optional): `ANTHROPIC_API_KEY`. It is sent to the Worker on every deploy.
   - Variable (optional): `PRODUCTION_URL`, your address with no trailing slash. If empty, the smoke test uses the address wrangler prints.
5. Push to `main`, then watch the Actions tab. The first deploy shows a backup warning. That is normal.

### Optional: staging
A throwaway copy to try changes on. Staging is off until you set the variable `STAGING_ENABLED` to `true`.
```bash
npx wrangler d1 create grand-scheme-staging      # paste the id into wrangler.jsonc under env.staging
npm run db:init:staging
npx wrangler secret put ANTHROPIC_API_KEY --env staging
```
Then add the `staging` environment in GitHub (Settings, Environments). Optionally add `STAGING_URL`. To approve each release by hand, add yourself as a required reviewer on a `production` environment.

## Everyday commands

```bash
npm run build        # regenerate public/index.html after editing app/index.html
npm test             # runs the checks in test/
npm run preflight    # are the Cloudflare settings filled in?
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

- **Bad release:** in the Cloudflare dashboard, Workers, planner, Deployments, pick the previous version and choose **Rollback**. Or `npx wrangler rollback`.
- **Bad data:** restore a backup with `npx wrangler d1 execute grand-scheme --remote --file backups/<file>.sql`. Back up first; this replaces rows with the same ids.
- The release pipeline takes a backup right before each production deploy (download it from that run's Artifacts).

## Watching it

Logs and traces are on. Dashboard, Workers, planner, **Logs**. Each Claude call writes one line with the model and token counts, so you can see what it costs. Add an alert in the dashboard (Notifications) for Worker errors if you want an email when something breaks.

## Security checklist

- Secrets live only in Cloudflare and GitHub secrets, never in files. CI fails if a key-shaped string appears in the app or worker.
- Sign-up is open while the app is in private beta. Close it, or add a daily limit per account, before you share the link or add a Claude key.
- Keep the repository private. Turn on GitHub's secret scanning.
- For stronger access control later, put the site behind Cloudflare Access (free for up to 50 people) so only your email can open it.
- Dependabot opens weekly update pull requests. CI must pass before you merge them.
