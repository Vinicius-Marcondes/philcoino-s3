import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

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

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://localhost:${SERVER_PORT}`, changeOrigin: true } },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
