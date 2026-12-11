// A real SQLite database (built into Node) shaped like Cloudflare D1, with the project's migrations applied.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";

// Cloudflare's runtime has crypto.subtle.timingSafeEqual; Node does not, so add the same function for tests.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

export function makeDB() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations/", import.meta.url)).sort()) {
    db.exec(readFileSync(new URL("../migrations/" + f, import.meta.url), "utf8"));
  }
  return {
    async batch(statements) { const r = []; for (const st of statements) r.push(await st.run()); return r; },
    prepare(sql) {
      const st = db.prepare(sql);
      let args = [];
      const q = {
        bind(...a) { args = a; return q; },
        async all() { return { results: st.all(...args) }; },
        async first() { return st.get(...args) ?? null; },
        async run() { st.run(...args); return { success: true }; },
      };
      return q;
    },
  };
}
