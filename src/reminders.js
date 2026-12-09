// Daily reminders: a timer wakes the Worker, it works out whether a reminder is due, and sends an
// empty "push" to the phone. The phone's service worker then asks /api/digest for the words to show.
// (Sending no message body means no encryption code to maintain, and the text is only ever sent to you, over HTTPS.)

const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  encText: (s) => b64u.enc(new TextEncoder().encode(s)),
};

// ---- Dates in the person's time zone ---------------------------------------------------------
export function localParts(now, tz) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}
const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const addDays = (date, n) => { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const WINDOW = 180; // still send up to 3 hours late (in case a timer run is missed), never later

// Which reminders are due right now? Returns "morning", "evening" or null.
export function dueNow(row, now = new Date()) {
  if (!row || !row.enabled) return null;
  const { date, hm } = localParts(now, row.tz || "Africa/Lusaka");
  const m = mins(hm);
  if (row.evening && row.last_evening !== date && m >= mins(row.evening) && m < mins(row.evening) + WINDOW) return "evening";
  if (row.last_morning !== date && m >= mins(row.morning) && m < mins(row.morning) + WINDOW) return "morning";
  return null;
}

// ---- The words in the notification -----------------------------------------------------------
const hasKids = (n) => Array.isArray(n.kids) && n.kids.length > 0;
const isDone = (n) => (hasKids(n) ? n.kids.every(isDone) : !!n.done);
function walk(n, f) { for (const k of n.kids || []) { f(k); walk(k, f); } }

export function buildDigest(goals, now = new Date(), tz = "Africa/Lusaka") {
  const { date, hm } = localParts(now, tz);
  const planned = [], overdue = [], soon = [];
  let focus = null;
  const weekEnd = addDays(date, 7);
  for (const g of goals) walk(g, (n) => {
    if (n.day === date) { planned.push(n); if (n.focus === date) focus = n; }
    if (!hasKids(n) && !n.done && n.due) {
      if (n.due < date) overdue.push(n);
      else if (n.due <= weekEnd && n.day !== date) soon.push(n);
    }
  });
  const open = planned.filter((n) => !isDone(n));
  const evening = mins(hm) >= 17 * 60;
  const trim = (t) => (t.length > 60 ? t.slice(0, 57) + "..." : t);
  let title, body;
  if (evening) {
    if (planned.length && !open.length) { title = "Nice work today"; body = `All ${planned.length} planned tasks are done.`; }
    else if (planned.length) { title = `${planned.length - open.length} of ${planned.length} done today`; body = "Still open: " + open.slice(0, 2).map((n) => trim(n.t)).join("; "); }
    else { title = "Nothing planned today"; body = "Take one minute to pick tomorrow's focus."; }
  } else {
    title = focus ? "Today's focus: " + trim(focus.t) : planned.length ? "Your plan for today" : "Pick today's focus";
    const bits = [];
    if (planned.length) bits.push(`${planned.length} planned`);
    if (overdue.length) bits.push(`${overdue.length} overdue`);
    if (soon.length) bits.push(`${soon.length} due this week`);
    body = bits.length ? bits.join(", ") + "." : "Nothing planned yet. Open the app and choose what matters most.";
    if (!focus && open.length) body += " Start with: " + trim(open[0].t);
  }
  return { title, body, kind: evening ? "evening" : "morning", date };
}

export async function loadGoals(env, userId) {
  const { results } = await env.DB.prepare("SELECT id, data FROM docs WHERE user_id = ?1 AND id != '_profile'").bind(userId).all();
  return results.map((r) => { try { return JSON.parse(r.data); } catch { return null; } }).filter(Boolean);
}

// ---- Sending the push (VAPID, RFC 8292) -------------------------------------------------------
export async function vapidHeaders(env, endpoint, now = Date.now()) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const aud = new URL(endpoint).origin;
  const head = b64u.encText(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u.encText(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${claims}`));
  return { Authorization: `vapid t=${head}.${claims}.${b64u.enc(sig)}, k=${env.VAPID_PUBLIC}`, TTL: "7200", Urgency: "normal", "Content-Length": "0" };
}

export async function sendPush(env, endpoint, fetchImpl = fetch) {
  if (!env.VAPID_PRIVATE_JWK || !env.VAPID_PUBLIC || !env.VAPID_SUBJECT) return { ok: false, status: 0, reason: "not_configured" };
  const r = await fetchImpl(endpoint, { method: "POST", headers: await vapidHeaders(env, endpoint) });
  return { ok: r.ok, status: r.status, gone: r.status === 404 || r.status === 410 };
}

// ---- Timer entry point -----------------------------------------------------------------------
// Looks at every person's reminder settings and sends the ones that are due.
export async function runReminders(env, now = new Date(), fetchImpl = fetch) {
  const { results } = await env.DB.prepare("SELECT * FROM push WHERE enabled = 1 AND user_id != 'legacy'").all();
  const out = [];
  for (const row of results) {
    const kind = dueNow(row, now);
    if (!kind) continue;
    const res = await sendPush(env, row.endpoint, fetchImpl);
    const { date } = localParts(now, row.tz);
    if (res.gone) {
      await env.DB.prepare("DELETE FROM push WHERE user_id = ?1").bind(row.user_id).run();
      console.log(JSON.stringify({ event: "push_gone", status: res.status }));
    } else {
      // Mark as handled even on a temporary failure, so a broken push service cannot cause repeats all day.
      const col = kind === "morning" ? "last_morning" : "last_evening";
      await env.DB.prepare(`UPDATE push SET ${col} = ?1 WHERE user_id = ?2`).bind(date, row.user_id).run();
    }
    console.log(JSON.stringify({ event: "reminder", kind, ok: res.ok, status: res.status }));
    out.push({ sent: kind, ...res });
  }
  return { sent: out.length ? out[0].sent : null, count: out.length, ...(out[0] || {}) };
}
