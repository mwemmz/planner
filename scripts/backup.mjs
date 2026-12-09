// Saves a dated copy of your goals: npm run db:backup   (add -- --staging for the staging database)
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
const staging = process.argv.includes("--staging");
mkdirSync("backups", { recursive: true });
const out = `backups/${staging ? "staging" : "production"}-${new Date().toISOString().slice(0, 10)}.sql`;
const args = ["wrangler", "d1", "export", staging ? "grand-scheme-staging" : "grand-scheme", "--remote", "--output", out];
if (staging) args.push("--env", "staging");
execFileSync("npx", args, { stdio: "inherit" });
console.log("Saved " + out + ". It holds your goals, so keep it private.");
