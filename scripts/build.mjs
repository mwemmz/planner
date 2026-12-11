// Copies app/index.html (the one source of the app) into public/index.html and adds the PWA tags.
// `node scripts/build.mjs --check` fails if public/index.html is out of date (used by CI).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

// The React parts are built by `vite build` (see vite.config.mjs); the page learns the hashed entry file from its manifest.
const manifestPath = "public/islands/.vite/manifest.json";
let entry = "";
if (existsSync(manifestPath)) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  const e = Object.values(m).find((x) => x.isEntry);
  if (e) entry = "/islands/" + e.file;
}
if (!entry) console.warn("No React parts found (run vite build first). The page will work without them.");
const src = readFileSync("app/index.html", "utf8");
const old = '<meta name="viewport" content="width=device-width,initial-scale=1">';
if (!src.includes(old)) throw new Error("viewport meta not found in app/index.html");
const tags = `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#141416">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="icon" href="/icons/icon-192.png">
`;
const out = src.replace(old, tags).replace('<meta name="gs-islands" content="">', `<meta name="gs-islands" content="${entry}">`);
if (process.argv.includes("--check")) {
  if (!existsSync("public/index.html") || readFileSync("public/index.html", "utf8") !== out) {
    console.error("public/index.html is out of date. Run: npm run build");
    process.exit(1);
  }
  console.log("public/index.html is up to date");
} else {
  writeFileSync("public/index.html", out);
  console.log("public/index.html written");
}
