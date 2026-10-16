/* What this build of the journal calls itself.
 *
 * Three sources, in order. JOURNAL_VERSION in the environment, when something
 * sets it. Then /app/VERSION, which the Dockerfile's build stage writes —
 * from the build arg, or from the tagged package.json when the host passes
 * none, which is Project Hub. Outside a container, the workspace manifest with
 * `-dev`, so a running `bun run dev` reports itself without a rebuild and
 * cannot pass itself off as a release.
 *
 * Deliberately NOT shared with the client, which cannot read a file at runtime
 * and gets the same string through vite's `define` instead. Two paths to one
 * number, which is the same arrangement the machine's half uses and for the
 * same reason.
 */
import { readFileSync } from "node:fs";

import pkg from "../../package.json" with { type: "json" };

function baked(): string {
  try {
    return readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();
  } catch {
    return "";
  }
}

export const JOURNAL_VERSION: string = process.env["JOURNAL_VERSION"] || baked() || `${pkg.version}-dev`;
