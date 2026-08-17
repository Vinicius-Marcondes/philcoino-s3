/* Characterise a steam approach, safely.
 *
 *   bun scripts/steam-climb.ts [host] <setpoint_c> [out.csv]
 *
 * ONE setpoint per run. Deliberately not a sweep — the same reasoning as
 * pump-step.ts: watch what the machine does, decide, then run the next one.
 *
 * REFUSES ANY SETPOINT WITHIN 10 C OF THE ARMED CEILING, read live from
 * /api/debug/limits rather than hardcoded. The cap was a fixed 115, which meant
 * it said nothing about what was actually armed — it would happily have allowed
 * 115 against a 120 C ceiling, and refused a perfectly safe 120 against 140.
 * Deriving it means the script tightens automatically whenever a commissioning
 * limit set is armed, and relaxes when production limits are.
 *
 * The refusal is convenience, not protection: a script check stops the request,
 * not the boiler. The real backstop is the armed ceiling in the firmware, which
 * latches overtemp_steam and cuts the element.
 *
 * Ctrl-C returns the machine to idle.
 */

import { lookup } from "node:dns/promises";
import { writeFileSync } from "node:fs";

/* How much room a setpoint must leave under whatever ceiling is armed. */
const REQUIRED_HEADROOM_C = 10;

const host = process.argv[2] ?? "philcoino-s3.local";
const setpoint = Number(process.argv[3]);
const outPath = process.argv[4] ?? `steam-${setpoint}.csv`;

if (!Number.isFinite(setpoint) || setpoint < 100) {
  console.error("usage: bun scripts/steam-climb.ts [host] <setpoint> [out.csv]");
  process.exit(1);
}

async function resolveHost(h: string) {
  if (!h.endsWith(".local")) return h;
  return (await lookup(h, { family: 4 })).address;
}
const base = `http://${await resolveHost(host)}`;

const limits = await (await fetch(`${base}/api/debug/limits`)).json() as any;
const cap = limits.steam_max_c - REQUIRED_HEADROOM_C;
console.log(`armed ceiling ${limits.steam_max_c} C (${limits.note}) -> cap ${cap} C`);
if (setpoint > cap) {
  console.error(`\n  ${setpoint} C leaves only ${(limits.steam_max_c - setpoint).toFixed(0)} C ` +
                `under the armed ${limits.steam_max_c} C ceiling.`);
  console.error(`  Need ${REQUIRED_HEADROOM_C} C. Arm a higher limit set, or lower the setpoint.`);
  process.exit(1);
}

const get = async () => (await fetch(`${base}/api/state`)).json() as Promise<any>;
const post = async (p: string, b?: unknown) => {
  const r = await fetch(base + p, {
    method: "POST", headers: { "content-type": "application/json" },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.text() };
};
const patch = async (b: unknown) =>
  (await fetch(`${base}/api/config`, {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
  })).json() as Promise<any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const before = await get();
if (before.fault) {
  console.error(`fault latched: ${before.fault} — clear it first`);
  process.exit(1);
}

const cfg = await patch({ steam_setpoint_c: setpoint });
if (Math.abs(cfg.steam_setpoint_c - setpoint) > 0.01) {
  console.error(`setpoint clamped to ${cfg.steam_setpoint_c} — cannot run as asked`);
  process.exit(1);
}
console.log(`steam setpoint ${cfg.steam_setpoint_c} C, starting from brew ${before.brew_c} C\n`);

let done = false;
const toIdle = async () => {
  if (done) return;
  done = true;
  await post("/api/mode", { mode: "idle" });
  console.log("\nmode -> idle (heater off)");
};
process.on("SIGINT", async () => { await toIdle(); process.exit(130); });

await post("/api/mode", { mode: "steam" });

type Row = { t: number; brew: number; steam: number; heater: number };
const rows: Row[] = [];
const t0 = Date.now();

/* Hold well past the first crossing.
 *
 * The original stop rule waited for the STEAM probe to settle, which happens in
 * about a minute — it sits next to the element. The BOILER takes far longer: on
 * the 105 C run the spread was still closing at ~0.1 C/s when the script quit,
 * so the brew-probe trail it reported (33.5 C) was a snapshot of a soak in
 * progress, not a settled figure, and sizing PID_BREW_BAND_C from it would have
 * been sizing against a number that was still moving. */
const HOLD_S = Number(process.env.HOLD_S ?? 240);
let peak = -Infinity, peakAt = 0, crossed = false, settleStart = 0;
while (Date.now() - t0 < (HOLD_S + 300) * 1000) {
  const s = await get();
  const t = (Date.now() - t0) / 1000;
  rows.push({ t, brew: s.brew_c, steam: s.steam_c, heater: s.heater });

  if (s.fault) { console.log(`\n\nFAULT: ${s.fault} at steam ${s.steam_c} C`); break; }
  if (s.steam_c > peak) { peak = s.steam_c; peakAt = t; }
  if (!crossed && s.steam_c >= setpoint) { crossed = true; settleStart = t; }

  process.stdout.write(
    `\r  ${t.toFixed(0).padStart(3)}s  steam ${s.steam_c.toFixed(2).padStart(6)}  ` +
    `brew ${s.brew_c.toFixed(2).padStart(6)}  spread ${(s.steam_c - s.brew_c).toFixed(1).padStart(5)}  ` +
    `heater ${(s.heater * 100).toFixed(0).padStart(3)}%   `);

  if (crossed && t - settleStart > HOLD_S) break;
  await sleep(1000);
}
await toIdle();

writeFileSync(outPath, "t_s,brew_c,steam_c,heater\n" +
  rows.map(r => `${r.t.toFixed(1)},${r.brew},${r.steam},${r.heater}`).join("\n") + "\n");

const last = rows[rows.length - 1];
const maxBrew = Math.max(...rows.map(r => r.brew));
console.log(`
  setpoint        ${setpoint.toFixed(2)} C
  peak steam      ${peak.toFixed(2)} C at ${peakAt.toFixed(0)}s
  OVERSHOOT       ${(peak - setpoint >= 0 ? "+" : "")}${(peak - setpoint).toFixed(2)} C
  peak brew       ${maxBrew.toFixed(2)} C
  final spread    ${(last.steam - last.brew).toFixed(2)} C
  ${rows.length} samples -> ${outPath}`);

/* Is the boiler still soaking? If the spread is still closing, the brew probe
 * has not finished rising and every number derived from it is provisional. */
const tail = rows.filter(r => r.t > last.t - 60);
const slope = tail.length > 1
  ? ((tail[tail.length - 1].steam - tail[tail.length - 1].brew) -
     (tail[0].steam - tail[0].brew)) / (tail[tail.length - 1].t - tail[0].t)
  : 0;
console.log(`
  spread closing at ${(-slope).toFixed(3)} C/s over the last 60 s
  ${Math.abs(slope) < 0.01 ? "-> settled: the brew peak above is the real trail"
                           : "-> STILL SOAKING: the brew probe has not finished rising,"
                             + "\n     so the trail above is a lower bound, not the trail"}`);

/* No formula here on purpose. An earlier version added a flat 15 C "model
 * error" to the projection and declared 130 C unsafe — but that 15 C was the
 * error of a SIMULATION predicting peak steam, and this is a measurement.
 * Applying it to measured data double-counts the caution and gives a confidently
 * wrong answer. Two measured setpoints give a trend; one gives a data point. */
console.log(`
  measured at ${setpoint} C:  overshoot ${(peak - setpoint >= 0 ? "+" : "")}${(peak - setpoint).toFixed(2)} C,
  peak ${peak.toFixed(2)} C against the armed ceiling.
  Run a second setpoint before extrapolating to 130.`);
