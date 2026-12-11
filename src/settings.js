// Settings: each person can save their own AI key (Claude, OpenAI or Gemini).
// The key is encrypted (AES-256-GCM) before it is stored, with a key made from the SETTINGS_KEY secret,
// so a copy of the database (for example a backup file) does not contain a usable key.
// The browser can save or remove the key but can never read it back; only the last 4 characters are shown.

import { PROVIDERS, MODEL_FORMAT, keyAccepted, cleanBaseUrl } from "./providers.js";

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// Older databases get the table the first time it is needed (same SQL as migrations/0004_user_keys.sql).
let ready = null;
export function ensureTable(env) {
  if (!ready) {
    ready = env.DB.prepare("CREATE TABLE IF NOT EXISTS user_keys (user_id TEXT PRIMARY KEY, key_enc TEXT NOT NULL, last4 TEXT NOT NULL, updated_at INTEGER NOT NULL)").run()
      .catch((e) => { ready = null; throw e; });
  }
  return ready;
}
export const resetForTests = () => { ready = null; };

async function aesKey(env, uid) {
  const base = await crypto.subtle.importKey("raw", enc.encode(env.SETTINGS_KEY), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode(uid), info: enc.encode("grand-scheme api key") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(env, uid, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env, uid), enc.encode(text));
  return b64u(iv) + "." + b64u(ct);
}
async function open(env, uid, sealed) {
  const [iv, ct] = sealed.split(".");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, await aesKey(env, uid), unb64u(ct)));
}


// The key to use for this person's AI calls: their own if saved, else the server's Claude key.
// What is sealed is JSON {provider, model, key}. (Keys saved by the first version are the bare key text, which means Claude.)
export async function keyFor(env, uid) {
  if (env.SETTINGS_KEY) {
    await ensureTable(env);
    const row = await env.DB.prepare("SELECT key_enc FROM user_keys WHERE user_id = ?1").bind(uid).first();
    if (row) {
      try {
        const text = await open(env, uid, row.key_enc);
        const v = text.startsWith("{") ? JSON.parse(text) : { provider: "claude", key: text };
        return { key: v.key, provider: v.provider || "claude", model: v.model || PROVIDERS[v.provider || "claude"].model, baseUrl: v.baseUrl, own: true };
      } catch { return { key: null, provider: "claude", own: true, broken: true }; } // SETTINGS_KEY changed: the saved key cannot be read any more
    }
  }
  return { key: env.ANTHROPIC_API_KEY || null, provider: "claude", model: env.CLAUDE_MODEL || PROVIDERS.claude.model, own: false };
}

const out = (status, body) => ({ status, body });

export async function getSettings(env, uid) {
  const canStore = !!env.SETTINGS_KEY;
  let own = null;
  if (canStore) {
    await ensureTable(env);
    const row = await env.DB.prepare("SELECT last4 FROM user_keys WHERE user_id = ?1").bind(uid).first();
    if (row) {
      const k = await keyFor(env, uid);
      own = { last4: row.last4, provider: k.provider, model: k.model, baseUrl: k.baseUrl || null };
    }
  }
  return out(200, { canStore, ownKey: own, serverKey: !!env.ANTHROPIC_API_KEY, providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [id, { label: p.label, model: p.model }])) });
}

export async function saveKey(env, uid, body, fetchImpl = fetch) {
  if (!env.SETTINGS_KEY) return out(503, { error: "no_settings_key", message: "The server needs a SETTINGS_KEY secret before it can store keys safely." });
  const provider = typeof body.provider === "string" && PROVIDERS[body.provider] ? body.provider : "claude";
  const P = PROVIDERS[provider];
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : P.model;
  let baseUrl;
  if (P.needsUrl) {
    baseUrl = cleanBaseUrl(body.baseUrl);
    if (!baseUrl) return out(400, { error: "bad_url", message: "Enter the provider's web address, starting with https:// (for example https://openrouter.ai/api/v1)." });
    if (!(typeof body.model === "string" && body.model.trim())) return out(400, { error: "bad_model", message: "Enter the model name this provider uses." });
  }
  if (!P.format.test(key)) return out(400, { error: "bad_key_format", message: `That doesn't look like a ${P.label} key.` });
  if (!MODEL_FORMAT.test(model)) return out(400, { error: "bad_model", message: "That model name has odd characters in it." });
  if (!(await keyAccepted(env, provider, key, fetchImpl, baseUrl))) return out(400, { error: "key_rejected", message: `${P.label} did not accept that key. Check it and try again.` });
  await ensureTable(env);
  await env.DB.prepare(
    "INSERT INTO user_keys (user_id, key_enc, last4, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id) DO UPDATE SET key_enc = excluded.key_enc, last4 = excluded.last4, updated_at = excluded.updated_at"
  ).bind(uid, await seal(env, uid, JSON.stringify({ provider, model, key, ...(baseUrl ? { baseUrl } : {}) })), key.slice(-4), Date.now()).run();
  return out(200, { ok: true, last4: key.slice(-4), provider, model, baseUrl: baseUrl || null });
}

export async function removeKey(env, uid) {
  await ensureTable(env);
  await env.DB.prepare("DELETE FROM user_keys WHERE user_id = ?1").bind(uid).run();
  return out(200, { ok: true });
}
