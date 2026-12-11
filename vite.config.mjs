// Builds the React "islands" (app/islands) into public/islands. The main app (app/index.html) stays one file
// and loads these on the hosted site only. Output names carry a hash, and scripts/build.mjs puts the entry in the page.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  base: "/islands/",
  publicDir: false,
  build: {
    outDir: "public/islands",
    emptyOutDir: true,
    manifest: true,
    target: "es2022",
    rollupOptions: { input: "app/islands/main.jsx" },
  },
});
