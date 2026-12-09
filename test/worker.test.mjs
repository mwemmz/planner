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

const env = (extra = {}) => ({ APP_PASSCODE: "secret-pass", DB: makeDB(), ASSETS: { fetch: async () => new Response("asset") }, ...extra });
const call = (e, path, opt = {}, pass = "secret-pass") =>
  worker.fetch(new Request("http://x" + path, { ...opt, headers: { authorization: "Bearer " + pass, ...(opt.headers || {}) } }), e);

test("ping is public and reports what is configured", async () => {
  const r = await worker.fetch(new Request("http://x/api/ping"), env());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, ai: false, db: true });
});

test("non-api paths are served from static assets", async () => {
  const r = await worker.fetch(new Request("http://x/"), env());
  assert.equal(await r.text(), "asset");
});

test("a wrong or missing passcode is refused", async () => {
  const e = env();
  assert.equal((await call(e, "/api/docs", {}, "nope")).status, 401);
  assert.equal((await worker.fetch(new Request("http://x/api/docs"), e)).status, 401);
});

test("no APP_PASSCODE configured means everything is refused", async () => {
  const r = await call(env({ APP_PASSCODE: undefined }), "/api/docs", {}, "");
  assert.equal(r.status, 401);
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
