import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import pkg from "../package.json" with { type: "json" };

/* The dev loop here is the boring one, and that is worth saying out loud
 * because app/vite.config.ts is famously NOT: that one proxies /api but
 * deliberately not /ws, strips request headers by allowlist, and points the
 * socket straight at the machine. Every bit of that exists to work around the
 * ESP-IDF httpd.
 *
 * None of it applies. This server is Hono on Bun, it sets its own headers, and
 * there is no WebSocket. One proxy rule, no exceptions — and in production
 * there is no proxy at all, because Hono serves this bundle itself from the
 * same origin. */
/* Kept in step with the server's own PORT so the two cannot disagree — a proxy
 * pointed at a port nothing is serving fails as an empty response body, which
 * looks like a broken API rather than a misconfigured dev server. */
const SERVER_PORT = process.env["PORT"] ?? "3001";

/* What this bundle calls itself. The Dockerfile passes the real one in; the
 * `-dev` fallback marks a bundle nobody stamped so it cannot pass itself off as
 * a release. Same arrangement as the server's version.ts, which reads the same
 * manifest — the client just cannot read a file at runtime. */
const JOURNAL_VERSION = process.env["JOURNAL_VERSION"] ?? `${pkg.version}-dev`;

export default defineConfig({
  /* Relative, so the bundle assumes no mount point. The server rewrites these
   * to absolute URLs under BASE_PATH when it serves index.html — they cannot
   * stay relative, or a deep link resolves them under /shots/. See
   * server/src/spa.ts. */
  base: "./",
  plugins: [react(), tailwindcss()],
  define: { __JOURNAL_VERSION__: JSON.stringify(JOURNAL_VERSION) },
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://localhost:${SERVER_PORT}`, changeOrigin: true } },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
