// Checks on the files that make up the installable app.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("the app's inline script has no syntax errors", () => {
  const html = read("public/index.html");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  const dir = mkdtempSync(join(tmpdir(), "gs-"));
  scripts.forEach((s, i) => {
    const f = join(dir, `s${i}.js`);
    writeFileSync(f, s);
    execFileSync(process.execPath, ["--check", f]);
  });
});

test("the manifest is valid and every icon exists", () => {
  const m = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(m.display, "standalone");
  assert.ok(m.icons.some((i) => i.purpose === "maskable"));
  for (const i of m.icons) assert.ok(existsSync(new URL("../public" + i.src, import.meta.url)), i.src);
});

test("the page links the manifest and registers the service worker", () => {
  const html = read("public/index.html");
  assert.match(html, /rel="manifest"/);
  assert.match(html, /serviceWorker\.register\('\/sw\.js'\)/);
});

test("no secrets are in the app or the worker", () => {
  for (const f of ["public/index.html", "src/worker.js", "wrangler.jsonc"]) {
    assert.doesNotMatch(read(f), /sk-ant-[A-Za-z0-9_-]{10,}/, f);
  }
});

test("the service worker never caches /api", () => {
  assert.match(read("public/sw.js"), /startsWith\("\/api\/"\)/);
});
