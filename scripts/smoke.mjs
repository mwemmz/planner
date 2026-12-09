// After a deploy: node scripts/smoke.mjs https://your-app.workers.dev
const base = (process.argv[2] || "").replace(/\/$/, "");
if (!base) { console.error("usage: node scripts/smoke.mjs <url>"); process.exit(2); }
const get = async (p) => { const r = await fetch(base + p); return { r, t: await r.text() }; };
let failed = 0;
const check = (name, ok) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; };
const ping = await get("/api/ping");
check("api answers", ping.r.status === 200);
const j = JSON.parse(ping.t || "{}");
check("database is bound", j.db === true);
console.log((j.ai === true ? "PASS " : "WARN ") + "Claude key is set (only a warning)");
const page = await get("/");
check("app page loads", page.r.status === 200 && page.t.includes("Grand Scheme"));
check("manifest loads", (await get("/manifest.webmanifest")).r.status === 200);
check("service worker loads", (await get("/sw.js")).r.status === 200);
check("data is private without a passcode", (await get("/api/docs")).r.status === 401);
process.exit(failed ? 1 : 0);
