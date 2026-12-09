// Grand Scheme: API for the planner PWA.
// /api/docs   your goals, stored in D1 so every device sees the same plan
// /api/ai     asks Claude; the Anthropic key stays here as a secret and never reaches the browser
import Anthropic from "@anthropic-ai/sdk";
import { buildDigest, loadGoals, runReminders, sendPush, localParts } from "./reminders.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function sha256(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

// Constant-time passcode check (hash both sides so lengths match).
async function authorized(request, env) {
  if (!env.APP_PASSCODE) return false;
  const header = request.headers.get("authorization") || "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const [a, b] = await Promise.all([sha256(given), sha256(env.APP_PASSCODE)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DOC = 512 * 1024;

async function docs(request, env, id) {
  if (request.method === "GET" && !id) {
    const { results } = await env.DB.prepare("SELECT id, data, updated_at FROM docs ORDER BY updated_at").all();
    return json({ docs: results.map((r) => ({ id: r.id, data: JSON.parse(r.data), updated_at: r.updated_at })) });
  }
  if (!id || !ID.test(id)) return json({ error: "bad id" }, 400);
  if (request.method === "PUT") {
    const body = await request.text();
    if (body.length > MAX_DOC) return json({ error: "too large" }, 413);
    try { JSON.parse(body); } catch { return json({ error: "not JSON" }, 400); }
    await env.DB.prepare(
      "INSERT INTO docs (id, data, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
    ).bind(id, body, Date.now()).run();
    return json({ ok: true });
  }
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM docs WHERE id = ?1").bind(id).run();
    return json({ ok: true });
  }
  return json({ error: "method not allowed" }, 405);
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const validTz = (tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };

// /api/push        GET  current reminder settings   PUT  save the phone's push address and times   DELETE  turn off
// /api/push/test   POST send a notification right now
// /api/digest      GET  the words for the notification (the phone asks for this when a push arrives)
async function push(request, env, sub) {
  if (sub === "test" && request.method === "POST") {
    const row = await env.DB.prepare("SELECT * FROM push WHERE id = 'main'").first();
    if (!row) return json({ error: "no_subscription" }, 404);
    const r = await sendPush(env, row.endpoint);
    if (r.gone) await env.DB.prepare("DELETE FROM push WHERE id = 'main'").run();
    return json({ ok: r.ok, status: r.status, reason: r.reason || (r.gone ? "expired" : undefined) }, r.ok ? 200 : 502);
  }
  if (request.method === "GET") {
    const row = await env.DB.prepare("SELECT enabled, tz, morning, evening FROM push WHERE id = 'main'").first();
    return json({ configured: !!(env.VAPID_PRIVATE_JWK && env.VAPID_PUBLIC && env.VAPID_SUBJECT), publicKey: env.VAPID_PUBLIC || null, settings: row ? { ...row, enabled: !!row.enabled } : null });
  }
  if (request.method === "DELETE") { await env.DB.prepare("DELETE FROM push WHERE id = 'main'").run(); return json({ ok: true }); }
  if (request.method === "PUT") {
    const b = await request.json();
    let ep;
    try { ep = new URL(b.endpoint); } catch { return json({ error: "bad endpoint" }, 400); }
    if (ep.protocol !== "https:") return json({ error: "bad endpoint" }, 400);
    const tz = validTz(b.tz) ? b.tz : "Africa/Lusaka";
    const morning = HM.test(b.morning) ? b.morning : "07:00";
    const evening = b.evening && HM.test(b.evening) ? b.evening : null;
    await env.DB.prepare(
      "INSERT INTO push (id, endpoint, enabled, tz, morning, evening) VALUES ('main', ?1, ?2, ?3, ?4, ?5) " +
      "ON CONFLICT(id) DO UPDATE SET endpoint = excluded.endpoint, enabled = excluded.enabled, tz = excluded.tz, morning = excluded.morning, evening = excluded.evening"
    ).bind(b.endpoint, b.enabled === false ? 0 : 1, tz, morning, evening).run();
    return json({ ok: true });
  }
  return json({ error: "method not allowed" }, 405);
}

async function digest(env) {
  const row = await env.DB.prepare("SELECT tz FROM push WHERE id = 'main'").first();
  return json(buildDigest(await loadGoals(env), new Date(), (row && row.tz) || "Africa/Lusaka"));
}

async function ai(request, env) {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!env.ANTHROPIC_API_KEY) return json({ error: "no_key", message: "The server has no ANTHROPIC_API_KEY secret yet." }, 503);
  const { prompt, effort } = await request.json();
  if (typeof prompt !== "string" || !prompt || prompt.length > 60000) return json({ error: "bad prompt" }, 400);
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  try {
    const msg = await client.beta.messages.create({
      model: env.CLAUDE_MODEL || "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: ["low", "medium", "high"].includes(effort) ? effort : "medium" },
      // If a safety check declines, the API retries on a suitable fallback model in the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: prompt }],
    });
    if (msg.stop_reason === "refusal") return json({ error: "refused", message: "Claude declined this request." }, 422);
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    console.log(JSON.stringify({ event: "ai", model: msg.model, in: msg.usage.input_tokens, out: msg.usage.output_tokens, stop: msg.stop_reason }));
    return json({ text, truncated: msg.stop_reason === "max_tokens" });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ error: "rate_limited" }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "bad_key", message: "The ANTHROPIC_API_KEY secret was rejected." }, 502);
    if (err instanceof Anthropic.APIError) {
      console.error(JSON.stringify({ event: "ai_error", status: err.status, message: err.message }));
      return json({ error: "api_error" }, 502);
    }
    throw err;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/ping") return json({ ok: true, ai: !!env.ANTHROPIC_API_KEY, db: !!env.DB });
    if (!(await authorized(request, env))) return json({ error: "wrong passcode" }, 401);
    try {
      if (url.pathname === "/api/ai") return await ai(request, env);
      if (url.pathname === "/api/digest" && request.method === "GET") return await digest(env);
      const pm = url.pathname.match(/^\/api\/push(?:\/(test))?$/);
      if (pm) return await push(request, env, pm[1]);
      const m = url.pathname.match(/^\/api\/docs(?:\/([^/]+))?$/);
      if (m) return await docs(request, env, m[1] && decodeURIComponent(m[1]));
      return json({ error: "not found" }, 404);
    } catch (err) {
      console.error(JSON.stringify({ event: "error", path: url.pathname, message: String(err && err.message) }));
      return json({ error: "server error" }, 500);
    }
  },
  // Runs on the timer in wrangler.jsonc ("triggers"), whether or not the app is open.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runReminders(env).catch((err) => console.error(JSON.stringify({ event: "reminder_error", message: String(err && err.message) }))));
  },
};
