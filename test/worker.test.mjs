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
    const r = await worker.fetch(new Request("http://x/api/auth/signup", { method: "POST", body: JSON.stringify({ email, password: "correct horse", name: "Me", code: e.APP_PASSCODE }) }), e);
    t[email] = (await r.json()).token;
  }
  return t[email];
}
const call = async (e, path, opt = {}, token) =>
  worker.fetch(new Request("http://x" + path, { ...opt, headers: { authorization: "Bearer " + (token ?? (await login(e))), ...(opt.headers || {}) } }), e);

test("ping is public and reports what is configured", async () => {
  const r = await worker.fetch(new Request("http://x/api/ping"), env());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, ai: false, db: true, accounts: true });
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
const signupBody = (o = {}) => ({ email: "Ann@Example.com ", password: "long enough pw", name: "Ann", code: "secret-pass", ...o });

test("signing up needs the invite code, a real email and a long enough password", async () => {
  const e = env();
  assert.equal((await post(e, "/api/auth/signup", signupBody({ code: "wrong" }))).status, 403);
  assert.equal((await post(e, "/api/auth/signup", signupBody({ email: "nope" }))).status, 400);
  assert.equal((await post(e, "/api/auth/signup", signupBody({ password: "short" }))).status, 400);
  assert.equal((await post(env({ APP_PASSCODE: undefined }), "/api/auth/signup", signupBody())).status, 403);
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
