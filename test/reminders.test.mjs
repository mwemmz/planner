import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { dueNow, buildDigest, localParts, vapidHeaders, runReminders } from "../src/reminders.js";
import worker from "../src/worker.js";
import { makeDB } from "./d1.mjs";

const at = (iso) => new Date(iso); // Lusaka is UTC+2, so 07:00 there is 05:00 UTC
const row = (o = {}) => ({ enabled: 1, tz: "Africa/Lusaka", morning: "07:00", evening: "19:00", last_morning: null, last_evening: null, ...o });

test("local time is worked out in the person's time zone", () => {
  assert.deepEqual(localParts(at("2026-12-09T05:00:00Z"), "Africa/Lusaka"), { date: "2026-12-09", hm: "07:00" });
  assert.equal(localParts(at("2026-12-09T23:30:00Z"), "Africa/Lusaka").date, "2026-12-10");
});

test("the morning reminder is due from the chosen time, for 3 hours, once a day", () => {
  assert.equal(dueNow(row(), at("2026-12-09T04:59:00Z")), null);       // 06:59
  assert.equal(dueNow(row(), at("2026-12-09T05:00:00Z")), "morning");  // 07:00
  assert.equal(dueNow(row(), at("2026-12-09T07:59:00Z")), "morning");  // 09:59
  assert.equal(dueNow(row(), at("2026-12-09T08:00:00Z")), null);       // 10:00, too late
  assert.equal(dueNow(row({ last_morning: "2026-12-09" }), at("2026-12-09T05:15:00Z")), null);
});

test("the evening nudge is separate and can be switched off", () => {
  assert.equal(dueNow(row(), at("2026-12-09T17:00:00Z")), "evening"); // 19:00
  assert.equal(dueNow(row({ evening: null }), at("2026-12-09T17:00:00Z")), null);
  assert.equal(dueNow(row({ enabled: 0 }), at("2026-12-09T05:00:00Z")), null);
  assert.equal(dueNow(null, at("2026-12-09T05:00:00Z")), null);
});

const goals = [{ id: "g", title: "G", kids: [
  { id: "a", t: "Finish CS50P lecture 0", due: "2026-12-09", day: "2026-12-09", focus: "2026-12-09", kids: [] },
  { id: "b", t: "Set up GitHub", due: "2026-12-05", kids: [] },
  { id: "c", t: "Pick a name", due: "2026-12-12", kids: [] },
  { id: "d", t: "Done thing", due: "2026-12-09", day: "2026-12-09", done: true, kids: [] },
] }];

test("the morning message names the focus and counts what is waiting", () => {
  const d = buildDigest(goals, at("2026-12-09T05:00:00Z"));
  assert.equal(d.kind, "morning");
  assert.equal(d.title, "Today's focus: Finish CS50P lecture 0");
  assert.match(d.body, /2 planned, 1 overdue, 1 due this week/);
});

test("the evening message says what is still open", () => {
  const d = buildDigest(goals, at("2026-12-09T17:00:00Z"));
  assert.equal(d.kind, "evening");
  assert.equal(d.title, "1 of 2 done today");
  assert.match(d.body, /Still open: Finish CS50P lecture 0/);
});

test("an empty plan asks the person to choose a focus", () => {
  const d = buildDigest([], at("2026-12-09T05:00:00Z"));
  assert.equal(d.title, "Pick today's focus");
});

async function keys() {
  const kp = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", kp.privateKey);
  const raw = Buffer.from(await webcrypto.subtle.exportKey("raw", kp.publicKey)).toString("base64url");
  return { kp, env: { VAPID_PRIVATE_JWK: JSON.stringify(jwk), VAPID_PUBLIC: raw, VAPID_SUBJECT: "https://example.workers.dev" } };
}

test("the push signature is a valid ES256 token for the push service", async () => {
  const { kp, env } = await keys();
  const h = await vapidHeaders(env, "https://fcm.googleapis.com/fcm/send/abc");
  const m = h.Authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m);
  const claims = JSON.parse(Buffer.from(m[2], "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.sub, "https://example.workers.dev");
  assert.ok(claims.exp > Date.now() / 1000);
  const ok = await webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, kp.publicKey, Buffer.from(m[3], "base64url"), Buffer.from(`${m[1]}.${m[2]}`));
  assert.ok(ok);
  assert.equal(m[4], env.VAPID_PUBLIC);
});

test("the timer sends one push, then not again the same day", async () => {
  const { env: k } = await keys();
  const env = { ...k, DB: makeDB() };
  await env.DB.prepare("INSERT INTO push (user_id, endpoint, tz, morning, evening) VALUES ('u1', 'https://push.example/x', 'Africa/Lusaka', '07:00', NULL)").run();
  const calls = [];
  const fake = async (url, init) => { calls.push([url, init.headers.Authorization.slice(0, 10)]); return new Response(null, { status: 201 }); };
  assert.equal((await runReminders(env, at("2026-12-09T04:00:00Z"), fake)).sent, null);
  assert.equal((await runReminders(env, at("2026-12-09T05:00:00Z"), fake)).sent, "morning");
  assert.equal((await runReminders(env, at("2026-12-09T05:15:00Z"), fake)).sent, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "https://push.example/x");
  assert.equal((await runReminders(env, at("2026-12-10T05:00:00Z"), fake)).sent, "morning"); // next day
});

test("an expired phone address is removed instead of retried forever", async () => {
  const { env: k } = await keys();
  const env = { ...k, DB: makeDB() };
  await env.DB.prepare("INSERT INTO push (user_id, endpoint) VALUES ('u1', 'https://push.example/x')").run();
  const r = await runReminders(env, at("2026-12-09T05:00:00Z"), async () => new Response(null, { status: 410 }));
  assert.equal(r.gone, true);
  assert.equal(await env.DB.prepare("SELECT * FROM push").first(), null);
});

test("each person gets their own reminder, and only theirs", async () => {
  const { env: k } = await keys();
  const env = { ...k, DB: makeDB() };
  await env.DB.prepare("INSERT INTO push (user_id, endpoint, morning) VALUES ('u1', 'https://push.example/a', '07:00')").run();
  await env.DB.prepare("INSERT INTO push (user_id, endpoint, morning) VALUES ('u2', 'https://push.example/b', '23:00')").run();
  const urls = [];
  const fake = async (url) => { urls.push(url); return new Response(null, { status: 201 }); };
  await runReminders(env, at("2026-12-09T05:00:00Z"), fake);
  assert.deepEqual(urls, ["https://push.example/a"]);
});

test("the API saves reminder settings, checks them, and needs a login", async () => {
  const { env: k } = await keys();
  const env = { ...k, APP_PASSCODE: "p", PBKDF2_ITERS: "1000", DB: makeDB(), ASSETS: { fetch: async () => new Response("x") } };
  const su = await worker.fetch(new Request("http://x/api/auth/signup", { method: "POST", body: JSON.stringify({ email: "a@b.co", password: "password1", code: "p" }) }), env);
  const token = (await su.json()).token;
  const call = (path, opt = {}, t = token) => worker.fetch(new Request("http://x" + path, { ...opt, headers: { authorization: "Bearer " + t } }), env);
  assert.equal((await call("/api/push", {}, "bad")).status, 401);
  assert.equal((await call("/api/digest", {}, "bad")).status, 401);
  assert.equal((await call("/api/push", { method: "PUT", body: JSON.stringify({ endpoint: "http://insecure" }) })).status, 400);
  assert.equal((await call("/api/push", { method: "PUT", body: JSON.stringify({ endpoint: "https://push.example/z", morning: "08:30", evening: "nope", tz: "Not/AZone" }) })).status, 200);
  const j = await (await call("/api/push")).json();
  assert.equal(j.configured, true);
  assert.equal(j.settings.morning, "08:30");
  assert.equal(j.settings.evening, null);
  assert.equal(j.settings.tz, "Africa/Lusaka");
  const d = await (await call("/api/digest")).json();
  assert.ok(d.title);
  assert.equal((await call("/api/push", { method: "DELETE" })).status, 200);
  assert.equal((await (await call("/api/push")).json()).settings, null);
});
