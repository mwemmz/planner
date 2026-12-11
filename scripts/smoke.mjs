// After a deploy: node scripts/smoke.mjs https://your-app.workers.dev
const base = (process.argv[2] || "").replace(/\/$/, "");
if (!base) { console.error("usage: node scripts/smoke.mjs <url>  (no address found: set the PRODUCTION_URL variable in GitHub)"); process.exit(2); }
const get = async (p) => { const r = await fetch(base + p); return { r, t: await r.text() }; };
let failed = 0;
const check = (name, ok) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; };
// A fresh deploy can take a few seconds to answer everywhere, so try the first call a few times.
let ping;
for (let i = 0; i < 6; i++) {
  try { ping = await get("/api/ping"); if (ping.r.status === 200) break; } catch {}
  await new Promise((r) => setTimeout(r, 4000));
}
if (!ping) { console.error("FAIL could not reach " + base); process.exit(1); }
check("api answers", ping.r.status === 200);
const j = JSON.parse(ping.t || "{}");
check("database is bound", j.db === true);
console.log((j.ai === true ? "PASS " : "WARN ") + "Claude key is set (only a warning)");
const page = await get("/");
check("app page loads", page.r.status === 200 && page.t.includes("Grand Scheme"));
check("manifest loads", (await get("/manifest.webmanifest")).r.status === 200);
check("service worker loads", (await get("/sw.js")).r.status === 200);
check("data is private without a login", (await get("/api/docs")).r.status === 401);
process.exit(failed ? 1 : 0);
