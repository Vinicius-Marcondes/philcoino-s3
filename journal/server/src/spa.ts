/* index.html, served with the runtime path prefix written into it.
 *
 * A hosting platform may mount the journal at /platform/<id>/ and pass that in
 * BASE_PATH. Whether or not it strips the prefix before forwarding,
 * stripRequestBase() below takes it off on the way in, so the routes in app.ts
 * never see it — but the browser does. Vite builds with `base: "./"`,
 * which keeps the bundle free of any root assumption, and this module turns
 * those relative asset URLs into absolute ones under the prefix. They cannot
 * stay relative: on a deep link like /shots/abc, `./assets/x.js` resolves to
 * /shots/assets/x.js and the page loads blank.
 *
 * The prefix is also handed to the client as window.__BASE__, which
 * client/src/base.ts reads. Unset or empty means a domain root, and the output
 * is then the same as it always was apart from `__BASE__=""`.
 */

/** BASE_PATH, normalised to "" or "/a/b" with no trailing slash. Anything that
 *  is not plain path segments is refused at startup: the value is written into
 *  a <script>, and a quote or an angle bracket there is an injection rather
 *  than a misconfiguration worth tolerating. */
export function basePath(raw = process.env["BASE_PATH"] ?? ""): string {
  const base = raw.trim().replace(/\/+$/, "");
  if (base === "") return "";
  if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) {
    throw new Error(`BASE_PATH must look like /platform/abc, got ${JSON.stringify(raw)}`);
  }
  return base;
}

export function injectBase(html: string, base: string, machine = ""): string {
  return html
    .replace(/(src|href)="\.\/assets\//g, `$1="${base}/assets/`)
    .replace(
      "<head>",
      `<head>\n    <script>window.__BASE__=${JSON.stringify(base)};` +
        `window.__MACHINE_URL__=${JSON.stringify(machine)}</script>`,
    );
}

/** A request URL with the prefix taken off, or unchanged if it does not carry
 *  one.
 *
 *  Project Hub's path routing does NOT strip by default — the request arrives
 *  as /platform/<id>/api/... — while its `stripPrefix` option, `tailscale
 *  serve` with a path, and the health probe (which dials the container
 *  directly) all send it bare. Accepting both means one image works under
 *  every one of them, and nobody has to know which the host chose. The match
 *  is on a whole segment: /platform/p1x is not under /platform/p1. */
export function stripRequestBase(url: string, base: string): string {
  if (base === "") return url;
  const u = new URL(url);
  if (u.pathname === base) u.pathname = "/";
  else if (u.pathname.startsWith(`${base}/`)) u.pathname = u.pathname.slice(base.length);
  else return url;
  return u.toString();
}

/** Where the header's "machine" link points: the machine's OWN UI, opened by
 *  the browser. The journal never fetches from it — see docs/07-journal.md.
 *  Unset or empty gives the mDNS name the firmware advertises; `off` hides
 *  the link. Empty is the default rather than the off switch because compose
 *  passes an unset variable through as "" and cannot tell the two apart.
 *  Validated for the same reason as BASE_PATH: it is written into a <script>. */
export function machineUrl(raw = process.env["MACHINE_URL"]): string {
  const url = (raw ?? "").trim().replace(/\/+$/, "");
  if (url === "") return "http://philcoino-s3.local";
  if (url === "off") return "";
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(url)) {
    throw new Error(`MACHINE_URL must look like http://philcoino-s3.local, got ${JSON.stringify(raw)}`);
  }
  return url;
}
