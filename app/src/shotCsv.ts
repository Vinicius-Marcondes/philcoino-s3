/* The finished shot, as a file.
 *
 * This is the ONLY thing in the client that outlives the page, and it does so
 * by leaving: the browser gets a copy of the buffer, and philcoino keeps
 * nothing. There is no store, no endpoint and no list — the next shot wipes the
 * buffer on its start edge and a reload wipes it outright, exactly as before.
 * That is the whole argument for why a "save this shot" button does not
 * contradict the "no shot history" non-goal; it is written out in full in
 * docs/06-roadmap.md, next to the non-goal it answers.
 *
 * A leaf module, like format.ts and cx.ts: it imports the buffer and the store
 * and nothing imports it but the overlay in screens/Live.tsx.
 */

import { chartSnapshot, logSnapshot, netAtEnd, type LogSnapshot } from "./store/chart";
import { useMachine } from "./store/machine";
import type { Config } from "./api/types";
import { APP_VERSION } from "./version";

/** One CSV field.
 *
 * A null becomes an EMPTY FIELD, never a zero. `pressure_bar` is null when the
 * transducer is not reporting and 0 bar is a legitimate reading on an idle
 * machine — writing 0 would invent a reading, which is the same distinction the
 * chart draws as a gap in the line and Live draws as "—". NaN goes the same way
 * for the same reason.
 *
 * No quoting, and none is needed: `phase` is one of five fixed identifiers and
 * every number goes through toFixed or String, both of which always emit a dot
 * and never a comma. Do not add escaping machinery to a file format that cannot
 * produce a field needing it — and note that DECIMAL_SEPARATOR in format.ts
 * deliberately does not apply here. That constant is about what a person reads
 * on a screen; this is a data file, and it speaks the same C floats the API,
 * the firmware and scripts/log-telemetry.ts do.
 */
const cell = (v: number | string | null, dp?: number): string => {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (!Number.isFinite(v)) return "";
  return dp === undefined ? String(v) : v.toFixed(dp);
};

/** The last recorded value in one log column, by header.
 *
 * The fallback for everything the preamble would rather read live. Telemetry is
 * only null before the first frame or after the host is changed in Settings —
 * neither of which can happen with a shot in the buffer *and* nothing to fall
 * back to, so between the two the preamble is always answerable.
 */
const lastLogged = (snap: LogSnapshot, header: string): number | string | null => {
  const i = snap.columns.findIndex((c) => c.header === header);
  const col = i < 0 ? undefined : snap.rows[i];
  return col?.[col.length - 1] ?? null;
};

/** The settings that produced the shot.
 *
 * Only the ones that SHAPE a shot or are needed to INTERPRET a column: the
 * phase targets, the pump limits and the three calibrations without which
 * `pressure_bar`, `brew_c` and `pump_flow_mls` cannot be read as numbers. The
 * rest of the 28 fields are not omitted for brevity — they are omitted because
 * a preamble nobody reads is worse than a short one somebody does.
 */
const configLines = (c: Config): string[] => [
  `brew_setpoint_c=${c.brew_setpoint_c.toFixed(1)}` +
    ` brew_offset_c=${c.brew_offset_c.toFixed(2)}` +
    ` pid=${c.pid_kp}/${c.pid_ki}/${c.pid_kd}/${c.pid_kff}`,
  `preinfusion_pct=${c.preinfusion_pct} preinfusion_s=${c.preinfusion_s}` +
    ` preinfusion_bar=${c.preinfusion_bar.toFixed(1)}` +
    ` soak_s=${c.soak_s} soak_bar=${c.soak_bar.toFixed(1)}`,
  /* The soft start. Without these, two files with the same targets and wildly
   * different opening slopes look like the same shot pulled twice. */
  `preinfusion_ramp_s=${c.preinfusion_ramp_s.toFixed(1)}` +
    ` extract_ramp_s=${c.extract_ramp_s.toFixed(1)} ramp_curve=${c.ramp_curve}` +
    ` preinfusion_flow_mls=${c.preinfusion_flow_mls.toFixed(1)}` +
    ` soak_flow_mls=${c.soak_flow_mls.toFixed(1)}` +
    ` extract_flow_mls=${c.extract_flow_mls.toFixed(1)}`,
  `extract_pct=${c.extract_pct} extract_bar=${c.extract_bar.toFixed(1)}` +
    ` pump_min_pct=${c.pump_min_pct} pump_cap_pct=${c.pump_cap_pct}` +
    ` pump_flow_at_zero=${c.pump_flow_at_zero}`,
  `shot_target_g=${c.shot_target_g.toFixed(1)} stop_lead_g=${c.stop_lead_g.toFixed(2)}` +
    ` scale_factor=${c.scale_factor}`,
  `pressure_offset_bar=${c.pressure_offset_bar.toFixed(2)}` +
    ` pressure_offset_mv=${c.pressure_offset_mv.toFixed(1)}` +
    ` pressure_scale_mv_bar=${c.pressure_scale_mv_bar.toFixed(2)}`,
];

/** What the file says about itself, before the table starts.
 *
 * `#`-commented, which pandas takes with `comment="#"` and a spreadsheet shows
 * as a few text rows above the data. The alternative was a second file, which
 * is two things to keep together for one shot.
 */
/** How the shot tasted, as asked on Live's result card. The three words are
 *  the whole vocabulary: they need no coffee knowledge to answer, and each maps
 *  to one grind hint. Written as the `taste` preamble key; the journal reads it
 *  (META_KEYS in journal/shared/src/parseShotCsv.ts) and files it as a tag. */
export type Taste = "sour" | "right" | "bitter";

function preamble(snap: LogSnapshot, taste?: Taste): string[] {
  const tel = useMachine.getState().telemetry;
  const ota = useMachine.getState().ota;
  const { x } = chartSnapshot();
  const duration = x[x.length - 1] ?? 0;

  /* net_g comes from the SETTLE LATCH, not from live telemetry, and that is a
   * correction rather than a refinement.
   *
   * It used to read `tel.shot.net_g` at the moment this ran. The reasoning was
   * sound — the pump stopping is not the coffee stopping, net keeps climbing as
   * the group drips, and the settled figure is what stop_lead_g is tuned
   * against — but it was UNBOUNDED. Nothing said how long after the ending, and
   * the operator lifts the cup before pressing save, so the file recorded a
   * scale with nothing on it. A shot that poured 30.2 g was filed as -296.5 g.
   *
   * store/chart.ts now watches the drip land and freezes a value 3 s after the
   * ending, or the instant weight leaves the scale. `net_at` says which, so a
   * reader can tell a defended figure from one of the old live ones — a file
   * with no `net_at` is from before this and its net cannot be trusted.
   *
   * delivered_g is still read live, and that is correct: the FIRMWARE freezes
   * it at the ending (shot_update() returns early once the shot is inactive),
   * so there is nothing for it to drift into. */
  const latch = netAtEnd();
  const net = latch?.g ?? tel?.shot.net_g ?? lastLogged(snap, "net_g");
  const delivered = tel?.shot.delivered_g ?? lastLogged(snap, "delivered_g");
  const sim = tel?.sim ?? lastLogged(snap, "sim") === 1;

  const lines = [
    "philcoino shot graph export — a copy of one browser tab's buffer, not a machine record.",
    "docs/04-app.md explains what is in it and why nothing is kept on the machine.",
    `ended=${tel?.shot.last_end ?? "unknown"} duration_s=${cell(duration, 2)}` +
      ` delivered_g=${cell(delivered, 2)} net_g=${cell(net, 2)}` +
      /* WHEN net_g was taken, and it is not decoration. `settled` and
       * `cup-removed` are trustworthy; `rising` reads slightly light because
       * the puck was still draining at 3 s; `live` means this file was saved
       * before the window closed and net is whatever the scale said just then.
       * A file with NO net_at at all predates the latch entirely — see the
       * comment above, and journal/shared/src/metrics.ts, which uses exactly
       * this to decide whether it may believe the figure. */
      ` net_at=${latch === null ? "live" : `${latch.at}+${cell(latch.afterS, 1)}s`}` +
      ` samples=${x.length} sim=${sim ? 1 : 0}`,
    /* WHICH BUILDS produced this file, on their own line so the meta line above
     * stays readable.
     *
     * Not provenance for its own sake. The shot CSV is a contract between two
     * projects that build separately, and the UI and the firmware are
     * themselves flashed separately and drift apart. When a column changes
     * meaning — or a control law does — these two strings are the only thing in
     * the file that says which side of the change it came from; every other
     * figure here looks identical either way.
     *
     * firmware_version is EMPTY when /api/ota has not answered, which on
     * firmware older than that endpoint is permanent. Both keys must stay in
     * META_KEYS in journal/shared/src/parseShotCsv.ts: a key added here and not
     * there lands in the config map and reads as a machine setting. */
    /* `taste` rides on this line only when someone answered. A NEW preamble
     * key, which like a new column is additive: an old journal would file it
     * under config, which is why the journal is deployed before a machine
     * that sends it (docs/08-releases.md). */
    `app_version=${APP_VERSION} firmware_version=${cell(ota?.version ?? null)}` +
      (taste ? ` taste=${taste}` : ""),
  ];

  /* Stated rather than implied. A file cut off at the cap is a short file for a
   * long shot, which is indistinguishable from a short shot once the reason is
   * out of sight. */
  if (snap.truncated) {
    lines.push(
      `TRUNCATED at ${x.length} samples — the tail of this shot is missing.` +
        " A shot that long is a bug; see MAX_SAMPLES in store/chart.ts.",
    );
  }

  lines.push(
    snap.config
      ? "config in force when the shot STARTED:"
      : "config=unavailable — it had not been fetched when this shot began.",
  );
  if (snap.config) lines.push(...configLines(snap.config));
  lines.push(snap.recipe ? `recipe_json=${JSON.stringify(snap.recipe)}` : "recipe_json=unavailable");

  return lines.map((l) => `# ${l}`);
}

/** The whole file. */
export function buildShotCsv(taste?: Taste): string {
  const snap = logSnapshot();
  const rows = snap.rows[0]?.length ?? 0;

  const out = preamble(snap, taste);
  out.push(snap.columns.map((c) => c.header).join(","));
  for (let i = 0; i < rows; i++) {
    out.push(snap.columns.map((c, col) => cell(snap.rows[col]?.[i] ?? null, c.dp)).join(","));
  }

  /* Trailing newline: a file that does not end in one confuses `wc -l`, and
   * some spreadsheet importers drop the last row. */
  return out.join("\n") + "\n";
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** What the browser saves it as.
 *
 * THE ONE PLACE IN app/src THAT READS THE BROWSER'S CLOCK, and the exception is
 * deliberate. Every clock the UI *displays* comes from telemetry — there is no
 * setInterval and no Date.now() behind a single rendered number, because the
 * firmware owns the shot clock and a locally-ticked one would drift against it.
 * Naming a file is not displaying a clock: nothing renders from this, no
 * duration is computed from it, and it is never compared against a machine
 * figure, so there is nothing for it to be wrong about. What it buys is a
 * download folder that sorts, which is the one thing telemetry cannot provide —
 * `t` is milliseconds since boot and resets every time the machine is switched
 * off.
 *
 * The shot's own figures are still in the name, and they still come from the
 * machine: how long it ran, what landed in the cup, and why it stopped. `sim`
 * is in the name as well as in every row, because a simulated shot filed
 * alongside real ones is the one confusion here that would matter.
 */
export function shotFilename(): string {
  const snap = logSnapshot();
  const tel = useMachine.getState().telemetry;
  const { x } = chartSnapshot();

  const d = new Date();
  const stamp =
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}`;

  const seconds = Math.round(x[x.length - 1] ?? 0);
  /* The same latched figure as the preamble. A filename saying -296.5g and a
   * preamble saying 30.2g would be worse than either alone. */
  const net = netAtEnd()?.g ?? tel?.shot.net_g ?? lastLogged(snap, "net_g");
  const sim = tel?.sim ?? lastLogged(snap, "sim") === 1;
  const end = tel?.shot.last_end ?? "unknown";

  return [
    "shot",
    sim ? "sim" : null,
    stamp,
    `${seconds}s`,
    `${cell(net, 1) || "0.0"}g`,
    end,
  ]
    .filter((part) => part !== null)
    .join("-") + ".csv";
}

/** Hand the file to the browser.
 *
 * An object URL and a synthetic click, which is the only way a page can offer a
 * file it generated itself. Two details are load-bearing on the phone this is
 * used from:
 *
 *   - the anchor is APPENDED to the document before it is clicked. A detached
 *     anchor works in Chrome and does nothing at all in older WebKit, which is
 *     the browser most likely to be holding this page.
 *   - the URL is revoked on the NEXT TASK, not immediately. Revoking
 *     synchronously after click() cancels the download in Safari — the fetch
 *     for the blob has not started yet. This is the only setTimeout in the
 *     client and it is not a clock: it defers a cleanup by one turn of the
 *     event loop and nothing is timed against it.
 */
export function downloadShotCsv(): void {
  const blob = new Blob([buildShotCsv()], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = shotFilename();
  document.body.append(a);
  a.click();
  a.remove();

  setTimeout(() => URL.revokeObjectURL(url), 0);
}
