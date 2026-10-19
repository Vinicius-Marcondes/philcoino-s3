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

/* The zone the stamp was written in. São Paulo because that is where the
 * machine and its operator are; the server takes it from JOURNAL_TZ so a
 * machine elsewhere does not need a code change. */
export const DEFAULT_SHOT_TZ = "America/Sao_Paulo";

/* The instant at which the wall clock in `timeZone` read y-mo-d hh:mm.
 *
 * Intl can format an instant into a zone but not parse a wall time out of one,
 * so: guess that the wall time is UTC, see what the zone's clock read at that
 * instant, and move by the difference. Twice, because the offset at the guess
 * and at the answer can differ across a DST change. Brazil has had none since
 * 2019; the second pass costs nothing and keeps JOURNAL_TZ honest elsewhere. */
function wallTimeIn(
  y: number,
  mo: number,
  d: number,
  hh: number,
  mm: number,
  timeZone: string,
): Date {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const wall = Date.UTC(y, mo - 1, d, hh, mm);
  const read = (t: number): number => {
    const p: Record<string, number> = {};
    for (const part of fmt.formatToParts(t)) p[part.type] = Number(part.value);
    return Date.UTC(p["year"]!, p["month"]! - 1, p["day"]!, p["hour"]!, p["minute"]!);
  };
  let t = wall;
  for (let i = 0; i < 2; i++) t += wall - read(t);
  return new Date(t);
}

export function parseShotFilename(name: string, timeZone = DEFAULT_SHOT_TZ): FilenameFacts {
  const base = name.replace(/^.*[/\\]/, "");
  const stamp = STAMP.exec(base);

  if (stamp === null) {
    return { pulledAt: null, sim: false, durationS: null, netG: null, ended: null };
  }

  const [, sim, y, mo, d, hh, mm] = stamp;

  /* The OPERATOR'S wall time, in a zone that is passed in — never the zone of
   * whatever process happens to run this.
   *
   * shotFilename() builds the stamp from new Date()'s local getters in the
   * machine's page, so it is São Paulo time with no offset written anywhere.
   * This used to read it back with new Date(y, mo, d, hh, mm), the local time
   * of the PARSER — on the assumption that the parser runs where the operator
   * is. It does not: it runs in the journal's container, whose zone is UTC, so
   * a shot pulled at 16:37 was stored as 16:37Z and every screen showed 13:37.
   * `bun run dev` on the operator's laptop is in São Paulo, so it never showed
   * there, and the whole archive shifted together, so it never looked wrong. */
  const pulledAt = wallTimeIn(
    Number(y),
    Number(mo),
    Number(d),
    Number(hh),
    Number(mm),
    timeZone,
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
