// Stops a deploy early, with a plain message, when wrangler.jsonc still has placeholders.
// node scripts/preflight.mjs            production
// node scripts/preflight.mjs --env staging
import { readFileSync } from "node:fs";

const staging = process.argv.includes("--env") && process.argv[process.argv.indexOf("--env") + 1] === "staging";
// wrangler.jsonc allows comments; strip full-line and trailing ones (not inside the URLs we use).
const text = readFileSync("wrangler.jsonc", "utf8").split("\n").map((l) => l.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/\s.*$/, "")).join("\n");
const cfg = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1"));
const c = staging ? cfg.env?.staging : cfg;
const errors = [];
const warns = [];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

if (!c) errors.push("wrangler.jsonc has no staging section.");
else {
  const id = c.d1_databases?.[0]?.database_id || "";
  if (!uuid.test(id)) errors.push(`D1 database_id is not set${staging ? " for staging" : ""}. Run: npx wrangler d1 create ${c.d1_databases?.[0]?.database_name || "grand-scheme"}, then paste the id into wrangler.jsonc.`);
  const v = c.vars || {};
  if (/PASTE|YOURNAME/.test(`${v.VAPID_PUBLIC} ${v.VAPID_SUBJECT}`)) warns.push("Reminders are not set up (VAPID_PUBLIC / VAPID_SUBJECT are placeholders). The app works without them. See README, Daily reminders.");
}
for (const w of warns) console.log(`::warning::${w}`);
for (const e of errors) console.log(`::error::${e}`);
console.log(errors.length ? "Preflight FAILED" : "Preflight OK");
process.exit(errors.length ? 1 : 0);
