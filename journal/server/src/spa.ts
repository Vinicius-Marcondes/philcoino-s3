/* index.html, served with the runtime path prefix written into it.
 *
 * A hosting platform may mount the journal at /platform/<id>/ and pass that in
 * BASE_PATH, stripping it before the request arrives — so the routes in
 * index.ts never see it, but the browser does. Vite builds with `base: "./"`,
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

export function injectBase(html: string, base: string): string {
  return html
    .replace(/(src|href)="\.\/assets\//g, `$1="${base}/assets/`)
    .replace("<head>", `<head>\n    <script>window.__BASE__=${JSON.stringify(base)}</script>`);
}
