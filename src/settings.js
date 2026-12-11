// Settings: each person can save their own Claude API key.
// The key is encrypted (AES-256-GCM) before it is stored, with a key made from the SETTINGS_KEY secret,
// so a copy of the database (for example a backup file) does not contain a usable key.
// The browser can save or remove the key but can never read it back; only the last 4 characters are shown.

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// Older databases get the table the first time it is needed (same SQL as migrations/0004_user_keys.sql).
let ready = null;
export function ensureTable(env) {
  if (!ready) {
    ready = env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS user_keys (user_id TEXT PRIMARY KEY, key_enc TEXT NOT NULL, last4 TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, key_enc TEXT NOT NULL, last4 TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (user_id, name))"),
    ])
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

export const KEY_FORMAT = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;

// The key to use for this person's Claude calls: their own if saved, else the server's.
export async function keyFor(env, uid) {
  if (env.SETTINGS_KEY) {
    await ensureTable(env);
    const row = await env.DB.prepare("SELECT key_enc FROM user_keys WHERE user_id = ?1").bind(uid).first();
    if (row) {
      try { return { key: await open(env, uid, row.key_enc), own: true }; }
      catch { return { key: null, own: true, broken: true }; } // SETTINGS_KEY changed: the saved key cannot be read any more
    }
  }
  return { key: env.ANTHROPIC_API_KEY || null, own: false };
}

// Asks Anthropic whether the key is accepted (a free, tiny request). Only a 401 (bad key) counts as invalid.
async function accepted(env, key, fetchImpl) {
  try {
    const r = await fetchImpl((env.ANTHROPIC_API_BASE || "https://api.anthropic.com") + "/v1/models?limit=1", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } });
    return r.status !== 401;
  } catch { return true; } // cannot reach Anthropic right now: save it anyway, the first real call will tell
}

const out = (status, body) => ({ status, body });

export async function getSettings(env, uid) {
  const canStore = !!env.SETTINGS_KEY;
  let own = null;
  if (canStore) {
    await ensureTable(env);
    own = await env.DB.prepare("SELECT last4 FROM user_keys WHERE user_id = ?1").bind(uid).first();
  }
  return out(200, { canStore, ownKey: own ? { last4: own.last4 } : null, serverKey: !!env.ANTHROPIC_API_KEY });
}

export async function saveKey(env, uid, body, fetchImpl = fetch) {
  if (!env.SETTINGS_KEY) return out(503, { error: "no_settings_key", message: "The server needs a SETTINGS_KEY secret before it can store keys safely." });
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!KEY_FORMAT.test(key)) return out(400, { error: "bad_key_format", message: "That doesn't look like a Claude API key. It starts with sk-ant-." });
  if (!(await accepted(env, key, fetchImpl))) return out(400, { error: "key_rejected", message: "Anthropic did not accept that key. Check it and try again." });
  await ensureTable(env);
  await env.DB.prepare(
    "INSERT INTO user_keys (user_id, key_enc, last4, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id) DO UPDATE SET key_enc = excluded.key_enc, last4 = excluded.last4, updated_at = excluded.updated_at"
  ).bind(uid, await seal(env, uid, key), key.slice(-4), Date.now()).run();
  return out(200, { ok: true, last4: key.slice(-4) });
}

export async function removeKey(env, uid) {
  await ensureTable(env);
  await env.DB.prepare("DELETE FROM user_keys WHERE user_id = ?1").bind(uid).run();
  return out(200, { ok: true });
}

// ---- Other API keys: any name and value, kept encrypted. They can be shown again to their owner, never to anyone else. ----
const MAX_KEYS = 20;
const noStore = out(503, { error: "no_settings_key", message: "The server needs a SETTINGS_KEY secret before it can store keys safely." });

export async function listKeys(env, uid) {
  if (!env.SETTINGS_KEY) return noStore;
  await ensureTable(env);
  const { results } = await env.DB.prepare("SELECT id, name, last4 FROM api_keys WHERE user_id = ?1 ORDER BY name").bind(uid).all();
  return out(200, { keys: results });
}

export async function putKey(env, uid, body) {
  if (!env.SETTINGS_KEY) return noStore;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (!name || name.length > 40) return out(400, { error: "bad_name", message: "Give the key a name of 1 to 40 characters." });
  if (value.length < 4 || value.length > 500) return out(400, { error: "bad_value", message: "Paste the key (4 to 500 characters)." });
  await ensureTable(env);
  const have = await env.DB.prepare("SELECT id FROM api_keys WHERE user_id = ?1 AND name = ?2").bind(uid, name).first();
  if (!have) {
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?1").bind(uid).first()).n;
    if (n >= MAX_KEYS) return out(400, { error: "too_many", message: `You can keep up to ${MAX_KEYS} keys. Delete one first.` });
  }
  const sealed = await seal(env, uid, value);
  if (have) await env.DB.prepare("UPDATE api_keys SET key_enc = ?1, last4 = ?2 WHERE id = ?3 AND user_id = ?4").bind(sealed, value.slice(-4), have.id, uid).run();
  else await env.DB.prepare("INSERT INTO api_keys (id, user_id, name, key_enc, last4, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(crypto.randomUUID(), uid, name, sealed, value.slice(-4), Date.now()).run();
  return out(200, { ok: true });
}

export async function revealKey(env, uid, id) {
  if (!env.SETTINGS_KEY) return noStore;
  await ensureTable(env);
  const row = await env.DB.prepare("SELECT key_enc FROM api_keys WHERE id = ?1 AND user_id = ?2").bind(id, uid).first();
  if (!row) return out(404, { error: "not_found" });
  try { return out(200, { value: await open(env, uid, row.key_enc) }); }
  catch { return out(409, { error: "unreadable", message: "This key can't be read any more (SETTINGS_KEY changed). Save it again." }); }
}

export async function deleteKey(env, uid, id) {
  await ensureTable(env);
  await env.DB.prepare("DELETE FROM api_keys WHERE id = ?1 AND user_id = ?2").bind(id, uid).run();
  return out(200, { ok: true });
}
