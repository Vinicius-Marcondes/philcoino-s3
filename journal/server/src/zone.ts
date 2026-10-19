import { DEFAULT_SHOT_TZ } from "shared";

/* The zone a shot filename's stamp is read in. See shared/src/filename.ts.
 *
 * Explicit rather than TZ on the container: the parser's answer must not
 * depend on where the server happens to run, which is exactly the assumption
 * that once stored every shot three hours early. Checked here, once, so a typo
 * fails boot instead of failing every upload. */
export function shotTimeZone(raw = process.env["JOURNAL_TZ"] ?? ""): string {
  const zone = raw.trim() === "" ? DEFAULT_SHOT_TZ : raw.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    throw new Error(`JOURNAL_TZ must be an IANA zone like America/Sao_Paulo, got ${JSON.stringify(raw)}`);
  }
  return zone;
}

export const SHOT_TZ = shotTimeZone();
