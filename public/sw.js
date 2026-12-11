// Offline support: the app shell is cached; /api is never cached (your data and Claude go live).
const CACHE = "grand-scheme-v4";
const AUTH = "gs-auth"; // holds your login token so a notification can fetch today's message
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== AUTH).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  // Pages: network first so updates show, cache when offline.
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put("/", copy)); return r; }).catch(() => caches.match("/")));
    return;
  }
  // Everything else (icons, Google Fonts): cache first, then refresh in the background.
  e.respondWith(caches.match(e.request).then((hit) => {
    const net = fetch(e.request).then((r) => { if (r.ok || r.type === "opaque") { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});

// ---- Reminders ----
self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "token") {
    e.waitUntil(caches.open(AUTH).then((c) => (e.data.token ? c.put("/__token", new Response(String(e.data.token))) : c.delete("/__token"))));
  }
});
async function showReminder() {
  let title = "Grand Scheme", body = "Open the app to see today's plan.";
  try {
    const c = await caches.open(AUTH), r = await c.match("/__token");
    const token = r ? await r.text() : "";
    const d = await fetch("/api/digest", { headers: { authorization: "Bearer " + token } });
    if (d.ok) { const j = await d.json(); title = j.title || title; body = j.body || body; }
  } catch (err) { /* offline: show the generic message */ }
  // Every push must show a notification (iPhone requires it), so we always do.
  return self.registration.showNotification(title, { body, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", tag: "grand-scheme-daily", renotify: true, data: { url: "/#today" } });
}
self.addEventListener("push", (e) => e.waitUntil(showReminder()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if ("focus" in c) { c.navigate && c.navigate("/#today"); return c.focus(); }
    return self.clients.openWindow("/#today");
  }));
});
