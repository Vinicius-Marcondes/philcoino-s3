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

const PATTERN =
  /^shot(-sim)?-(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(?:-(\d+)s)?(?:-([\d.]+)g)?(?:-([a-z_]+))?\.csv$/i;

export function parseShotFilename(name: string): FilenameFacts {
  const base = name.replace(/^.*[/\\]/, "");
  const m = PATTERN.exec(base);
  if (m === null) {
    return { pulledAt: null, sim: false, durationS: null, netG: null, ended: null };
  }

  const [, sim, y, mo, d, hh, mm, secs, grams, ended] = m;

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

  return {
    pulledAt: Number.isNaN(pulledAt.getTime()) ? null : pulledAt,
    sim: sim !== undefined,
    durationS: secs === undefined ? null : Number(secs),
    netG: grams === undefined ? null : Number(grams),
    ended: ended ?? null,
  };
}
