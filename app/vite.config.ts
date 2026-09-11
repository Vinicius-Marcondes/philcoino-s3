import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

import pkg from "./package.json" with { type: "json" };

/* What this bundle calls itself.
 *
 * scripts/build-web.sh computes the real one — `<version>+<sha>[-dirty]`, from
 * app/package.json and git, shared with `pc` through scripts/version.sh. The
 * fallback is for `./pc dev` and for anyone running vite by hand, and it is
 * deliberately marked: a bundle nobody stamped must not be able to pass itself
 * off as a release. */
const APP_VERSION = process.env.PHILCOINO_APP_VER ?? `${pkg.version}-dev`;

/* Where `./pc dev` reaches the machine. One knob for both the REST proxy below
 * and the socket in machine.ts, so they can never disagree.
 *
 * Override it when your browser's resolver will not do mDNS:
 *     VITE_MACHINE_HOST=192.168.1.42 ./pc dev
 * Measured, not hypothetical — see the resolver note in docs/04-app.md. */
const MACHINE_HOST = (mode: string) =>
  loadEnv(mode, ".", "VITE_").VITE_MACHINE_HOST || "philcoino-s3.local";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],

  build: {
    /* SPIFFS has no directories: the whole path is one flat object name capped
     * by CONFIG_SPIFFS_OBJ_NAME_LEN. Vite's default `assets/<name>-<hash>.js`
     * runs about 30 characters, well inside it — scripts/build-web.sh still
     * gates on the real limit rather than trusting that. */
    assetsDir: "assets",
    /* Every byte lives in a 2 MB flash partition and is served by a
     * single-core-ish HTTP server, so fewer, smaller files beat readable ones.
     * No sourcemaps: build-web.sh deleted them anyway. */
    sourcemap: false,
    /* One request instead of two for anything this small. */
    assetsInlineLimit: 4096,
    /* The firmware serves .css and .js from a fixed content-type table in
     * web_ui.c. Nothing here should emit an extension outside it. */
    target: "es2022",
  },

  server: {
    /* REST is proxied so the dev page is SAME-ORIGIN, exactly as it is in
     * production where the machine serves it.
     *
     * This is not a convenience. The firmware sends no Access-Control-* headers
     * at all, so a page on localhost calling philcoino-s3.local directly gets
     * every REST response withheld by the browser. Proxying avoids that without
     * widening the firmware's surface for a dev-only need.
     *
     * The WEBSOCKET is deliberately NOT here, and that asymmetry is the point:
     * WS is exempt from CORS, so the socket never needed a proxy — and Vite's
     * ws proxy cannot complete the ESP-IDF handshake anyway, which was measured,
     * not assumed. The upgrade dies with `write EPIPE` and the client sits in
     * CONNECTING forever, while the same socket opened straight at the machine
     * streams telemetry fine (`bun scripts/ws-probe.ts`). So `machine.ts` points
     * the socket at the machine directly in development. See its `socketHost`. */
    proxy: {
      "/api": {
        target: `http://${MACHINE_HOST(mode)}`,
        changeOrigin: true,
        /* Strip the request down to what the firmware actually reads.
         *
         * MEASURED: `CONFIG_HTTPD_MAX_REQ_HDR_LEN` is 1024, and a real Chrome
         * request set (user-agent, four sec-ch-ua-*, three sec-fetch-*,
         * accept-language, referer, priority) plus the three x-forwarded-*
         * headers the proxy adds goes over it. The machine then answers
         * "Header fields are too long for server to interpret", which
         * `refreshConfig()` swallows by design — so Settings would silently
         * render 28 empty fields with no error anywhere.
         *
         * A browser talking DIRECTLY to the machine fits inside 1024, which is
         * why production is unaffected and why the fix belongs here rather than
         * in the firmware. An allowlist, not a blocklist: the next Chrome
         * version will invent another header, and the machine reads none of
         * them. */
        configure: (proxy) => {
          const KEEP = new Set(["host", "accept", "accept-encoding", "content-type", "content-length"]);
          proxy.on("proxyReq", (proxyReq) => {
            for (const name of proxyReq.getHeaderNames()) {
              if (!KEEP.has(name.toLowerCase())) proxyReq.removeHeader(name);
            }
          });
        },
      },
    },
  },

  /* Handed to the client so the socket and the proxy point at the same machine.
   * `define` rather than a bare env read, so it is a compile-time constant and
   * disappears from a production build along with the branch that uses it. */
  define: {
    __MACHINE_HOST__: JSON.stringify(MACHINE_HOST(mode)),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
}));
