/* When was this shot pulled?
 *
 * THE FILE DOES NOT SAY. `t_ms` is milliseconds since boot and resets whenever
 * the machine is switched off; `t_s` is relative to the shot's own start. There
 * is no absolute clock anywhere inside a philcoino export, and that is
 * deliberate — app/AGENTS.md records that the firmware owns every clock the UI
 * renders and that the browser's clock is read in exactly one place.
 *
 * That one place is the FILENAME. shotFilename() in app/src/shotCsv.ts stamps
 * it precisely so a downloads folder sorts, which is the one thing telemetry
 * cannot give. So the filename is not decoration here, it is the only date this
 * archive will ever have, and parsing it is load-bearing.
 *
 *     shot-2026-09-06-1637-19s-15.3g-target.csv
 *     shot-sim-2026-09-06-1637-19s-15.3g-target.csv
 *          └─ inserted when the frame was simulated
 *
 * A renamed file falls back to the filesystem mtime, and the shot records WHICH
 * of the two it got. A dashboard that plots shots over time must not silently
 * present an mtime — a file copied between machines carries a today that is a
 * lie, and a lie on a time axis is invisible.
 */

export type PulledAtSource = "filename" | "mtime" | "manual";

export interface FilenameFacts {
  pulledAt: Date | null;
  sim: boolean;
  /** Seconds, as the writer rounded it. Cross-checked against the preamble at
   *  ingest: a mismatch means the file was renamed by hand and the date is
   *  suspect too. */
  durationS: number | null;
  netG: number | null;
  ended: string | null;
}

/* The stamp, and NOTHING ELSE REQUIRED.
 *
 * This began as one anchored expression covering the stamp and all three
 * trailing figures, and that was wrong in a way real data found within days:
 *
 *     shot-2026-09-08-0926-57s--296.5g-target.csv
 *                              ^^ net weight of -296.5 g
 *
 * The scale had been knocked, the writer duly put a negative number in the
 * name, and the weight group did not allow a minus — so the whole match failed
 * and a file with `2026-09-08 09:26` written on its face was recorded as having
 * no date at all. An all-or-nothing pattern makes the LOAD-BEARING part
 * (the only clock this archive has) hostage to the decorative parts.
 *
 * So each piece is matched on its own and the date does not depend on any of
 * them. The figures are cross-checks; the stamp is the fact.
 */
const STAMP = /^shot(-sim)?-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(?=[-.]|$)/;

/* Each tolerates a leading minus, and each is optional. Anchored on the unit
 * letter followed by a separator so `-19s-` cannot be found inside something
 * else further along the name. */
const DURATION = /-(-?\d+(?:\.\d+)?)s(?=[-.]|$)/;
const WEIGHT = /-(-?\d+(?:\.\d+)?)g(?=[-.]|$)/;
const ENDED = /-([a-z_]+)\.csv$/i;

const numberFrom = (re: RegExp, s: string): number | null => {
  const m = re.exec(s);
  if (m?.[1] === undefined) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
};

export function parseShotFilename(name: string): FilenameFacts {
  const base = name.replace(/^.*[/\\]/, "");
  const stamp = STAMP.exec(base);

  if (stamp === null) {
    return { pulledAt: null, sim: false, durationS: null, netG: null, ended: null };
  }

  const [, sim, y, mo, d, hh, mm] = stamp;

  /* LOCAL time, matching the writer. shotFilename() builds the stamp from
   * new Date()'s local getters, so reading it back as UTC would shift every
   * shot in the archive by the operator's offset — three hours here, and
   * invisible because they would all shift together. */
  const pulledAt = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    0,
    0,
  );

  /* Only the part after the stamp, so a digit in the date cannot be read as a
   * duration by a pattern that happens to fit. */
  const tail = base.slice(stamp[0].length);

  return {
    pulledAt: Number.isNaN(pulledAt.getTime()) ? null : pulledAt,
    sim: sim !== undefined,
    durationS: numberFrom(DURATION, tail),
    netG: numberFrom(WEIGHT, tail),
    ended: ENDED.exec(tail)?.[1] ?? null,
  };
}
