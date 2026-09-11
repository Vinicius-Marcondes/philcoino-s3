/* What this build of the journal calls itself.
 *
 * Two sources, in order. In a container the image is built from a git checkout
 * that is no longer present at runtime, so the Dockerfile bakes the answer in
 * as a build arg; outside one, the workspace manifest is the truth and a
 * running `bun run dev` should not have to be rebuilt to report itself.
 *
 * Deliberately NOT shared with the client, which cannot read a file at runtime
 * and gets the same string through vite's `define` instead. Two paths to one
 * number, which is the same arrangement the machine's half uses and for the
 * same reason.
 */
import pkg from "../../package.json" with { type: "json" };

export const JOURNAL_VERSION: string = process.env["JOURNAL_VERSION"] || `${pkg.version}-dev`;
