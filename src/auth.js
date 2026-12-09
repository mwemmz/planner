// Accounts: email + password sign-up and login, and login tokens ("sessions").
// Passwords are never stored, only a PBKDF2-SHA256 hash with a random salt per person.
// Login tokens are random; only their SHA-256 hash is stored.

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

const MAX_ITERS = 100000; // the most Cloudflare's Web Crypto allows for PBKDF2
const SESSION_MS = 60 * 24 * 3600 * 1000;
const RENEW_MS = 30 * 24 * 3600 * 1000;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;

const iterations = (env) => Math.min(Number(env.PBKDF2_ITERS) || MAX_ITERS, MAX_ITERS);

async function derive(password, salt, iters) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iters }, key, 256);
}
const sha = (text) => crypto.subtle.digest("SHA-256", enc.encode(text));
const same = async (a, b) => crypto.subtle.timingSafeEqual(await sha(a), await sha(b));

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;
export const cleanEmail = (e) => (typeof e === "string" ? e.trim().toLowerCase() : "");
export const emailOk = (e) => e.length <= 254 && EMAIL.test(e);
export const passwordOk = (p) => typeof p === "string" && p.length >= 8 && p.length <= 200;

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });

async function newSession(env, userId, now) {
  const token = b64u(random(32));
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)")
    .bind(b64u(await sha(token)), userId, now + SESSION_MS, now).run();
  return token;
}

// Finds the person a request belongs to from its "Authorization: Bearer <token>" header. Returns { user, tokenHash } or null.
export async function authenticate(request, env, now = Date.now()) {
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token || token.length > 200) return null;
  const tokenHash = b64u(await sha(token));
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1"
  ).bind(tokenHash).first();
  if (!row || row.expires_at <= now) return null;
  // Stay logged in while you keep using the app: push the expiry out once it is within 30 days of ending.
  if (row.expires_at - now < RENEW_MS) {
    await env.DB.prepare("UPDATE sessions SET expires_at = ?1 WHERE token_hash = ?2").bind(now + SESSION_MS, tokenHash).run();
  }
  return { user: publicUser(row), tokenHash };
}

const fail = (status, error, message) => ({ status, body: { error, message } });

// POST /api/auth/signup  { email, password, name, code }
// Sign-up needs the invite code (the APP_PASSCODE secret), so strangers who find the address cannot make accounts and spend your Claude credit.
export async function signup(body, env, now = Date.now()) {
  if (!env.APP_PASSCODE) return fail(403, "signup_closed", "Sign-up is closed. Set the APP_PASSCODE secret on the server; it becomes the invite code.");
  const email = cleanEmail(body.email);
  if (!emailOk(email)) return fail(400, "bad_email", "Enter a valid email address.");
  if (!passwordOk(body.password)) return fail(400, "bad_password", "Use a password of at least 8 characters.");
  if (typeof body.code !== "string" || !(await same(body.code, env.APP_PASSCODE))) return fail(403, "bad_code", "That invite code is not right.");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  const first = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n === 0;
  const id = crypto.randomUUID();
  const salt = random(16), iters = iterations(env);
  const hash = b64u(await derive(body.password, salt, iters));
  try {
    await env.DB.prepare("INSERT INTO users (id, email, name, salt, hash, iters, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(id, email, name, b64u(salt), hash, iters, now).run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err && err.message))) return fail(409, "email_taken", "There is already an account with that email. Sign in instead.");
    throw err;
  }
  if (first) {
    // Goals saved before accounts existed belong to the first person who signs up.
    await env.DB.prepare("UPDATE docs SET user_id = ?1 WHERE user_id = 'legacy'").bind(id).run();
    await env.DB.prepare("UPDATE push SET user_id = ?1 WHERE user_id = 'legacy'").bind(id).run();
  }
  const token = await newSession(env, id, now);
  return { status: 201, body: { token, first, user: { id, email, name } } };
}

// POST /api/auth/login  { email, password }
export async function login(body, env, now = Date.now()) {
  const email = cleanEmail(body.email);
  const bad = fail(401, "bad_login", "Wrong email or password.");
  if (!email || typeof body.password !== "string" || body.password.length > 200) return bad;
  const u = await env.DB.prepare("SELECT * FROM users WHERE email = ?1").bind(email).first();
  if (!u) { await derive(String(body.password), random(16), iterations(env)); return bad; } // same work for unknown emails, so timing does not reveal who has an account
  if (u.locked_until > now) return fail(429, "locked", "Too many wrong tries. Wait a few minutes and try again.");
  const given = new Uint8Array(await derive(body.password, unb64u(u.salt), u.iters));
  const ok = crypto.subtle.timingSafeEqual(given, unb64u(u.hash));
  if (!ok) {
    const fails = u.fails + 1;
    await env.DB.prepare("UPDATE users SET fails = ?1, locked_until = ?2 WHERE id = ?3")
      .bind(fails >= LOCK_AFTER ? 0 : fails, fails >= LOCK_AFTER ? now + LOCK_MS : 0, u.id).run();
    return bad;
  }
  if (u.fails) await env.DB.prepare("UPDATE users SET fails = 0, locked_until = 0 WHERE id = ?1").bind(u.id).run();
  const token = await newSession(env, u.id, now);
  return { status: 200, body: { token, user: publicUser(u) } };
}

export async function logout(auth, env) {
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(auth.tokenHash).run();
  return { status: 200, body: { ok: true } };
}

// POST /api/auth/password  { current, next }  Changing it logs out every other device.
export async function changePassword(auth, body, env) {
  if (!passwordOk(body.next)) return fail(400, "bad_password", "Use a new password of at least 8 characters.");
  const u = await env.DB.prepare("SELECT * FROM users WHERE id = ?1").bind(auth.user.id).first();
  if (typeof body.current !== "string") return fail(400, "bad_password", "Enter your current password.");
  const given = new Uint8Array(await derive(body.current, unb64u(u.salt), u.iters));
  if (!crypto.subtle.timingSafeEqual(given, unb64u(u.hash))) return fail(401, "bad_login", "Your current password is wrong.");
  const salt = random(16), iters = iterations(env);
  await env.DB.prepare("UPDATE users SET salt = ?1, hash = ?2, iters = ?3 WHERE id = ?4")
    .bind(b64u(salt), b64u(await derive(body.next, salt, iters)), iters, u.id).run();
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2").bind(u.id, auth.tokenHash).run();
  return { status: 200, body: { ok: true } };
}

export async function purgeExpired(env, now = Date.now()) {
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?1").bind(now).run();
}
