// Grand Scheme: API for the planner PWA.
// /api/auth/*  sign up, log in, log out, change password
// /api/docs   your goals, stored in D1 so every device sees the same plan
// /api/ai     asks Claude; the Anthropic key stays here as a secret and never reaches the browser
import Anthropic from "@anthropic-ai/sdk";
import { authenticate, signup, login, logout, changePassword, purgeExpired } from "./auth.js";
import { keyFor, getSettings, saveKey, removeKey } from "./settings.js";
import { complete, ProviderError } from "./providers.js";
import { buildDigest, loadGoals, runReminders, sendPush, localParts } from "./reminders.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const reply = (r) => json(r.body, r.status);
const readJson = async (request) => { try { const b = await request.json(); return b && typeof b === "object" ? b : {}; } catch { return {}; } };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_DOC = 512 * 1024;

async function docs(request, env, uid, id) {
  if (request.method === "GET" && !id) {
    const { results } = await env.DB.prepare("SELECT id, data, updated_at FROM docs WHERE user_id = ?1 ORDER BY updated_at").bind(uid).all();
    return json({ docs: results.map((r) => ({ id: r.id, data: JSON.parse(r.data), updated_at: r.updated_at })) });
  }
  if (!id || !ID.test(id)) return json({ error: "bad id" }, 400);
  if (request.method === "PUT") {
    const body = await request.text();
    if (body.length > MAX_DOC) return json({ error: "too large" }, 413);
    try { JSON.parse(body); } catch { return json({ error: "not JSON" }, 400); }
    await env.DB.prepare(
      "INSERT INTO docs (user_id, id, data, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
    ).bind(uid, id, body, Date.now()).run();
    return json({ ok: true });
  }
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM docs WHERE user_id = ?1 AND id = ?2").bind(uid, id).run();
    return json({ ok: true });
  }
  return json({ error: "method not allowed" }, 405);
}

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const validTz = (tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };

// /api/push        GET  current reminder settings   PUT  save the phone's push address and times   DELETE  turn off
// /api/push/test   POST send a notification right now
// /api/digest      GET  the words for the notification (the phone asks for this when a push arrives)
async function push(request, env, uid, sub) {
  if (sub === "test" && request.method === "POST") {
    const row = await env.DB.prepare("SELECT * FROM push WHERE user_id = ?1").bind(uid).first();
    if (!row) return json({ error: "no_subscription" }, 404);
    const r = await sendPush(env, row.endpoint);
    if (r.gone) await env.DB.prepare("DELETE FROM push WHERE user_id = ?1").bind(uid).run();
    return json({ ok: r.ok, status: r.status, reason: r.reason || (r.gone ? "expired" : undefined) }, r.ok ? 200 : 502);
  }
  if (request.method === "GET") {
    const row = await env.DB.prepare("SELECT enabled, tz, morning, evening FROM push WHERE user_id = ?1").bind(uid).first();
    return json({ configured: !!(env.VAPID_PRIVATE_JWK && env.VAPID_PUBLIC && env.VAPID_SUBJECT), publicKey: env.VAPID_PUBLIC || null, settings: row ? { ...row, enabled: !!row.enabled } : null });
  }
  if (request.method === "DELETE") { await env.DB.prepare("DELETE FROM push WHERE user_id = ?1").bind(uid).run(); return json({ ok: true }); }
  if (request.method === "PUT") {
    const b = await request.json();
    let ep;
    try { ep = new URL(b.endpoint); } catch { return json({ error: "bad endpoint" }, 400); }
    if (ep.protocol !== "https:") return json({ error: "bad endpoint" }, 400);
    const tz = validTz(b.tz) ? b.tz : "Africa/Lusaka";
    const morning = HM.test(b.morning) ? b.morning : "07:00";
    const evening = b.evening && HM.test(b.evening) ? b.evening : null;
    await env.DB.prepare(
      "INSERT INTO push (user_id, endpoint, enabled, tz, morning, evening) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
      "ON CONFLICT(user_id) DO UPDATE SET endpoint = excluded.endpoint, enabled = excluded.enabled, tz = excluded.tz, morning = excluded.morning, evening = excluded.evening"
    ).bind(uid, b.endpoint, b.enabled === false ? 0 : 1, tz, morning, evening).run();
    return json({ ok: true });
  }
  return json({ error: "method not allowed" }, 405);
}

async function digest(env, uid) {
  const row = await env.DB.prepare("SELECT tz FROM push WHERE user_id = ?1").bind(uid).first();
  return json(buildDigest(await loadGoals(env, uid), new Date(), (row && row.tz) || "Africa/Lusaka"));
}

async function ai(request, env, uid) {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const { key, broken, provider, model, baseUrl } = await keyFor(env, uid);
  if (broken) return json({ error: "bad_key", message: "Your saved key can't be read any more. Save it again in Settings." }, 502);
  if (!key) return json({ error: "no_key", message: "Add your AI key in Settings (the gear)." }, 503);
  const { prompt, effort } = await request.json();
  if (typeof prompt !== "string" || !prompt || prompt.length > 60000) return json({ error: "bad prompt" }, 400);
  if (provider !== "claude") {
    try { return json(await complete(env, { provider, key, model, prompt, baseUrl })); }
    catch (err) {
      if (err instanceof ProviderError) {
        if (err.code === "bad_key") return json({ error: "bad_key", message: "The provider rejected your key. Check it in Settings." }, 502);
        if (err.code === "rate_limited") return json({ error: "rate_limited" }, 429);
        console.error(JSON.stringify({ event: "ai_error", provider, status: err.status }));
        return json({ error: "api_error", message: "The provider could not answer. Check the model name in Settings." }, 502);
      }
      throw err;
    }
  }
  const client = new Anthropic({ apiKey: key });
  try {
    const msg = await client.beta.messages.create({
      model,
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
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "bad_key", message: "Anthropic rejected the Claude API key. Check it in Settings." }, 502);
    if (err instanceof Anthropic.APIError) {
      console.error(JSON.stringify({ event: "ai_error", status: err.status, message: err.message }));
      return json({ error: "api_error", message: `Claude returned an error (status ${err.status}). ${err.status === 404 ? "The model name was not found. Check it in Settings." : err.status === 400 ? "The request was refused, often a wrong model name or no credit on the account." : "Try again in a minute."}` }, 502);
    }
    throw err;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/ping") return json({ ok: true, ai: !!env.ANTHROPIC_API_KEY, db: !!env.DB, accounts: true, ownKeys: !!env.SETTINGS_KEY });
    try {
      // Sign up and log in need no token; everything after this line needs a logged-in account.
      if (url.pathname === "/api/auth/signup" && request.method === "POST") return reply(await signup(await readJson(request), env));
      if (url.pathname === "/api/auth/login" && request.method === "POST") return reply(await login(await readJson(request), env));
      const auth = await authenticate(request, env);
      if (!auth) return json({ error: "not_logged_in", message: "Please sign in." }, 401);
      if (url.pathname === "/api/auth/me" && request.method === "GET") return json({ user: auth.user });
      if (url.pathname === "/api/auth/logout" && request.method === "POST") return reply(await logout(auth, env));
      if (url.pathname === "/api/auth/password" && request.method === "POST") return reply(await changePassword(auth, await readJson(request), env));
      const uid = auth.user.id;
      if (url.pathname === "/api/ai") return await ai(request, env, uid);
      if (url.pathname === "/api/settings" && request.method === "GET") return reply(await getSettings(env, uid));
      if (url.pathname === "/api/settings/key" && request.method === "PUT") return reply(await saveKey(env, uid, await readJson(request)));
      if (url.pathname === "/api/settings/key" && request.method === "DELETE") return reply(await removeKey(env, uid));
      if (url.pathname === "/api/digest" && request.method === "GET") return await digest(env, uid);
      const pm = url.pathname.match(/^\/api\/push(?:\/(test))?$/);
      if (pm) return await push(request, env, uid, pm[1]);
      const m = url.pathname.match(/^\/api\/docs(?:\/([^/]+))?$/);
      if (m) return await docs(request, env, uid, m[1] && decodeURIComponent(m[1]));
      return json({ error: "not found" }, 404);
    } catch (err) {
      console.error(JSON.stringify({ event: "error", path: url.pathname, message: String(err && err.message) }));
      return json({ error: "server error" }, 500);
    }
  },
  // Runs on the timer in wrangler.jsonc ("triggers"), whether or not the app is open.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(purgeExpired(env).catch(() => {}));
    ctx.waitUntil(runReminders(env).catch((err) => console.error(JSON.stringify({ event: "reminder_error", message: String(err && err.message) }))));
  },
};
