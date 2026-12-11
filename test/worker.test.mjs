// Runs with: npm test   (Node's built-in test runner, no extra packages)
import test from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import worker from "../src/worker.js";

// Cloudflare's runtime has crypto.subtle.timingSafeEqual; Node does not, so add the same function for tests.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

import { makeDB } from "./d1.mjs";

const env = (extra = {}) => ({ APP_PASSCODE: "secret-pass", PBKDF2_ITERS: "1000", DB: makeDB(), ASSETS: { fetch: async () => new Response("asset") }, ...extra });
// Signs a person up (once per env) and returns their login token; call(e, path, opt, token) uses it.
const tokens = new WeakMap();
async function login(e, email = "me@example.com") {
  if (!tokens.has(e)) tokens.set(e, {});
  const t = tokens.get(e);
  if (!t[email]) {
    const r = await worker.fetch(new Request("http://x/api/auth/signup", { method: "POST", body: JSON.stringify({ email, password: "correct horse", name: "Me" }) }), e);
    t[email] = (await r.json()).token;
  }
  return t[email];
}
const call = async (e, path, opt = {}, token) =>
  worker.fetch(new Request("http://x" + path, { ...opt, headers: { authorization: "Bearer " + (token ?? (await login(e))), ...(opt.headers || {}) } }), e);

test("ping is public and reports what is configured", async () => {
  const r = await worker.fetch(new Request("http://x/api/ping"), env());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, ai: false, db: true, accounts: true, ownKeys: false });
});

test("non-api paths are served from static assets", async () => {
  const r = await worker.fetch(new Request("http://x/"), env());
  assert.equal(await r.text(), "asset");
});

test("a wrong or missing login token is refused", async () => {
  const e = env();
  assert.equal((await call(e, "/api/docs", {}, "nope")).status, 401);
  assert.equal((await worker.fetch(new Request("http://x/api/docs"), e)).status, 401);
});

test("goals can be saved, listed and deleted", async () => {
  const e = env();
  assert.equal((await call(e, "/api/docs/g1", { method: "PUT", body: JSON.stringify({ id: "g1", title: "Goal" }) })).status, 200);
  const list = await (await call(e, "/api/docs")).json();
  assert.equal(list.docs.length, 1);
  assert.equal(list.docs[0].data.title, "Goal");
  assert.equal((await call(e, "/api/docs/g1", { method: "DELETE" })).status, 200);
  assert.equal((await (await call(e, "/api/docs")).json()).docs.length, 0);
});

test("bad ids, bad JSON and oversized bodies are rejected", async () => {
  const e = env();
  assert.equal((await call(e, "/api/docs/bad%20id!", { method: "PUT", body: "{}" })).status, 400);
  assert.equal((await call(e, "/api/docs/g1", { method: "PUT", body: "not json" })).status, 400);
  assert.equal((await call(e, "/api/docs/g1", { method: "PUT", body: JSON.stringify({ x: "a".repeat(600000) }) })).status, 413);
});

test("asking Claude without a key set explains what to do", async () => {
  const r = await call(env(), "/api/ai", { method: "POST", body: JSON.stringify({ prompt: "hi" }) });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, "no_key");
});

test("unknown API paths return 404", async () => {
  assert.equal((await call(env(), "/api/nope")).status, 404);
});

const post = (e, path, body, token) => worker.fetch(new Request("http://x" + path, { method: "POST", body: JSON.stringify(body), headers: token ? { authorization: "Bearer " + token } : {} }), e);
const signupBody = (o = {}) => ({ email: "Ann@Example.com ", password: "long enough pw", name: "Ann", ...o });

test("signing up needs a real email and a long enough password", async () => {
  const e = env();
  assert.equal((await post(e, "/api/auth/signup", signupBody({ email: "nope" }))).status, 400);
  assert.equal((await post(e, "/api/auth/signup", signupBody({ password: "short" }))).status, 400);
  const ok = await post(e, "/api/auth/signup", signupBody());
  assert.equal(ok.status, 201);
  const j = await ok.json();
  assert.equal(j.user.email, "ann@example.com");
  assert.ok(j.token.length > 30);
  assert.equal((await post(e, "/api/auth/signup", signupBody({ email: "ann@example.com" }))).status, 409);
});

test("passwords and tokens are not stored in readable form", async () => {
  const e = env();
  const { token } = await (await post(e, "/api/auth/signup", signupBody())).json();
  const u = await e.DB.prepare("SELECT * FROM users").first();
  assert.ok(!JSON.stringify(u).includes("long enough pw"));
  const s = await e.DB.prepare("SELECT * FROM sessions").first();
  assert.notEqual(s.token_hash, token);
});

test("logging in works, and a wrong password or unknown email gives the same answer", async () => {
  const e = env();
  await post(e, "/api/auth/signup", signupBody());
  const ok = await post(e, "/api/auth/login", { email: "ANN@example.com", password: "long enough pw" });
  assert.equal(ok.status, 200);
  const { token } = await ok.json();
  assert.equal((await (await call(e, "/api/auth/me", {}, token)).json()).user.name, "Ann");
  const a = await post(e, "/api/auth/login", { email: "ann@example.com", password: "wrong password" });
  const b = await post(e, "/api/auth/login", { email: "nobody@example.com", password: "wrong password" });
  assert.equal(a.status, 401);
  assert.deepEqual(await a.json(), await b.json());
});

test("five wrong passwords lock the account for a while", async () => {
  const e = env();
  await post(e, "/api/auth/signup", signupBody());
  for (let i = 0; i < 5; i++) await post(e, "/api/auth/login", { email: "ann@example.com", password: "bad password" });
  const r = await post(e, "/api/auth/login", { email: "ann@example.com", password: "long enough pw" });
  assert.equal(r.status, 429);
});

test("each person sees only their own goals", async () => {
  const e = env();
  const ann = await login(e, "ann@example.com"), bob = await login(e, "bob@example.com");
  await call(e, "/api/docs/g1", { method: "PUT", body: JSON.stringify({ id: "g1", title: "Ann's goal" }) }, ann);
  await call(e, "/api/docs/g1", { method: "PUT", body: JSON.stringify({ id: "g1", title: "Bob's goal" }) }, bob);
  assert.equal((await (await call(e, "/api/docs", {}, ann)).json()).docs[0].data.title, "Ann's goal");
  assert.equal((await (await call(e, "/api/docs", {}, bob)).json()).docs[0].data.title, "Bob's goal");
  await call(e, "/api/docs/g1", { method: "DELETE" }, bob);
  assert.equal((await (await call(e, "/api/docs", {}, ann)).json()).docs.length, 1);
});

test("logging out ends that login", async () => {
  const e = env();
  const t = await login(e);
  assert.equal((await call(e, "/api/auth/logout", { method: "POST" }, t)).status, 200);
  assert.equal((await call(e, "/api/docs", {}, t)).status, 401);
});

test("changing the password logs out other devices and needs the current one", async () => {
  const e = env();
  await post(e, "/api/auth/signup", signupBody());
  const t1 = (await (await post(e, "/api/auth/login", { email: "ann@example.com", password: "long enough pw" })).json()).token;
  const t2 = (await (await post(e, "/api/auth/login", { email: "ann@example.com", password: "long enough pw" })).json()).token;
  assert.equal((await post(e, "/api/auth/password", { current: "wrong", next: "brand new pass" }, t1)).status, 401);
  assert.equal((await post(e, "/api/auth/password", { current: "long enough pw", next: "brand new pass" }, t1)).status, 200);
  assert.equal((await call(e, "/api/docs", {}, t1)).status, 200);
  assert.equal((await call(e, "/api/docs", {}, t2)).status, 401);
  assert.equal((await post(e, "/api/auth/login", { email: "ann@example.com", password: "brand new pass" })).status, 200);
});

test("an expired login token is refused", async () => {
  const e = env();
  const t = await login(e);
  await e.DB.prepare("UPDATE sessions SET expires_at = 1").run();
  assert.equal((await call(e, "/api/docs", {}, t)).status, 401);
});

test("goals saved before accounts existed go to the first person who signs up", async () => {
  const e = env();
  await e.DB.prepare("INSERT INTO docs (user_id, id, data, updated_at) VALUES ('legacy', 'old', '{\"title\":\"Old\"}', 1)").run();
  const first = await login(e, "first@example.com");
  const second = await login(e, "second@example.com");
  assert.equal((await (await call(e, "/api/docs", {}, first)).json()).docs.length, 1);
  assert.equal((await (await call(e, "/api/docs", {}, second)).json()).docs.length, 0);
});

const GOOD_KEY = "sk-ant-api03-" + "a".repeat(40) + "WXYZ";
async function withFetch(status, fn) {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push([String(url), init]); return new Response("{}", { status }); };
  try { return await fn(seen); } finally { globalThis.fetch = real; }
}
const put = (e, body, token) => call(e, "/api/settings/key", { method: "PUT", body: JSON.stringify(body) }, token);

test("saving your own Claude key needs the SETTINGS_KEY secret", async () => {
  const e = env();
  const s = await (await call(e, "/api/settings")).json();
  assert.equal(s.canStore, false);
  assert.equal((await put(e, { key: GOOD_KEY })).status, 503);
});

test("your key is checked, stored encrypted, shown only as its last 4, and can be removed", async () => {
  const e = env({ SETTINGS_KEY: "a-long-random-secret-for-tests" });
  assert.equal((await put(e, { key: "hello" })).status, 400);
  await withFetch(401, async () => assert.equal((await put(e, { key: GOOD_KEY })).status, 400)); // Anthropic says no
  await withFetch(200, async (seen) => {
    assert.equal((await put(e, { key: GOOD_KEY })).status, 200);
    assert.equal(seen[0][1].headers["x-api-key"], GOOD_KEY);
  });
  const stored = await e.DB.prepare("SELECT * FROM user_keys").first();
  assert.ok(!JSON.stringify(stored).includes(GOOD_KEY));
  assert.equal(stored.last4, "WXYZ");
  const s = await (await call(e, "/api/settings")).json();
  assert.deepEqual(s.ownKey, { last4: "WXYZ", provider: "claude", model: "claude-opus-5-5", baseUrl: null });
  assert.ok(!JSON.stringify(s).includes("sk-ant"));
  assert.equal((await call(e, "/api/settings/key", { method: "DELETE" })).status, 200);
  assert.equal((await (await call(e, "/api/settings")).json()).ownKey, null);
});

test("Claude calls use the person's own key, and nobody else's", async () => {
  const e = env({ SETTINGS_KEY: "a-long-random-secret-for-tests" });
  const ann = await login(e, "ann@example.com"), bob = await login(e, "bob@example.com");
  await withFetch(200, async () => { await put(e, { key: GOOD_KEY }, ann); });
  // Ann has a key, so the "no key" answer is gone for her (the call then fails only because the test has no network); Bob still has none.
  const bobRes = await call(e, "/api/ai", { method: "POST", body: JSON.stringify({ prompt: "hi" }) }, bob);
  assert.equal(bobRes.status, 503);
  assert.equal((await bobRes.json()).error, "no_key");
  const { keyFor } = await import("../src/settings.js");
  const annId = (await e.DB.prepare("SELECT id FROM users WHERE email='ann@example.com'").first()).id;
  const bobId = (await e.DB.prepare("SELECT id FROM users WHERE email='bob@example.com'").first()).id;
  assert.equal((await keyFor(e, annId)).key, GOOD_KEY);
  assert.equal((await keyFor(e, bobId)).key, null);
});

test("without your own key the server's key is used", async () => {
  const e = env({ ANTHROPIC_API_KEY: "sk-ant-server", SETTINGS_KEY: "a-long-random-secret-for-tests" });
  const { keyFor } = await import("../src/settings.js");
  assert.equal((await keyFor(e, "someone")).key, "sk-ant-server");
});

test("OpenAI and Gemini keys can be saved with a model name, and the AI route calls the right provider", async () => {
  const e = env({ SETTINGS_KEY: "a-long-random-secret-for-tests" });
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).includes("/chat/completions")) return new Response(JSON.stringify({ choices: [{ message: { content: "hello from openai" } }] }), { status: 200 });
    if (String(url).includes(":generateContent")) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello from gemini" }] } }] }), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  try {
    const ask = async () => (await call(e, "/api/ai", { method: "POST", body: JSON.stringify({ prompt: "hi" }) })).json();
    assert.equal((await put(e, { provider: "openai", model: "my-model-1", key: "sk-" + "o".repeat(30) })).status, 200);
    assert.equal((await ask()).text, "hello from openai");
    const oa = calls.find((c) => c[0].includes("/chat/completions"));
    assert.equal(JSON.parse(oa[1].body).model, "my-model-1");
    assert.match(oa[1].headers.authorization, /^Bearer sk-o+$/);
    assert.equal((await put(e, { provider: "gemini", key: "A" + "g".repeat(38) })).status, 200);
    assert.equal((await ask()).text, "hello from gemini");
    assert.ok(calls.some((c) => c[0].includes("/models/gemini-3.6-flash:generateContent")));
    const s = await (await call(e, "/api/settings")).json();
    assert.equal(s.ownKey.provider, "gemini");
    assert.equal((await put(e, { provider: "openai", key: "short" })).status, 400);
  } finally { globalThis.fetch = real; }
});

test("a provider that rejects the key gives a clear answer", async () => {
  const e = env({ SETTINGS_KEY: "a-long-random-secret-for-tests" });
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response("{}", { status: String(url).includes("/chat/completions") ? 401 : 200 });
  try {
    await put(e, { provider: "openai", key: "sk-" + "o".repeat(30) });
    const r = await call(e, "/api/ai", { method: "POST", body: JSON.stringify({ prompt: "hi" }) });
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, "bad_key");
  } finally { globalThis.fetch = real; }
});

test("any OpenAI-compatible service works with your own address, model and key", async () => {
  const e = env({ SETTINGS_KEY: "a-long-random-secret-for-tests" });
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith("/chat/completions")) return new Response(JSON.stringify({ choices: [{ message: { content: "hello from custom" } }] }), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  try {
    const bad = (extra) => put(e, { provider: "custom", key: "my-secret-key-123", model: "m1", baseUrl: "https://api.example.com/v1", ...extra });
    for (const baseUrl of ["http://api.example.com/v1", "https://localhost/v1", "https://127.0.0.1/v1", "https://192.168.1.5/v1", "https://user:pw@api.example.com/v1", "https://internal/v1", "nonsense", ""]) {
      assert.equal((await bad({ baseUrl })).status, 400, baseUrl);
    }
    assert.equal((await bad({ model: "" })).status, 400);
    assert.equal((await bad({ model: "bad name!" })).status, 400);
    assert.equal((await bad({ model: "meta-llama/llama-3.3-70b:free" })).status, 200); // slashes and colons are normal in model names
    assert.equal((await put(e, { provider: "custom", key: "my-secret-key-123", model: "m1", baseUrl: "https://api.example.com/v1" })).status, 200);
    assert.equal((await bad({})).status, 200);
    const r = await (await call(e, "/api/ai", { method: "POST", body: JSON.stringify({ prompt: "hi" }) })).json();
    assert.equal(r.text, "hello from custom");
    const c = calls.find((x) => x[0].endsWith("/chat/completions"));
    assert.equal(c[0], "https://api.example.com/v1/chat/completions");
    assert.equal(JSON.parse(c[1].body).model, "m1");
    assert.equal(c[1].headers.authorization, "Bearer my-secret-key-123");
    const s = await (await call(e, "/api/settings")).json();
    assert.equal(s.ownKey.baseUrl, "https://api.example.com/v1");
  } finally { globalThis.fetch = real; }
});
