/* Full-rate telemetry capture to CSV.
 *
 *   bun scripts/log-telemetry.ts [host] [out.csv] [seconds]
 *
 * The WebSocket pushes at 10 Hz, which is 30x what HTTP polling managed and the
 * only way to see anything shorter than a few seconds. Every characterisation
 * and tuning run should go through this rather than through curl: 0.33 Hz
 * polling produced two wrong conclusions in a row — a phantom 5.5 C sensor dip
 * that does not exist, and a dead-time estimate off by a factor of five.
 *
 * Prints a live summary and a step-response fit at the end.
 */

import { lookup } from "node:dns/promises";

const host = process.argv[2] ?? "philcoino-s3.local";
const outPath = process.argv[3] ?? "telemetry.csv";
const seconds = Number(process.argv[4] ?? 180);

/* Bun's WebSocket does not resolve .local — see docs/04-app.md. */
async function resolveHost(h: string): Promise<string> {
  if (!h.endsWith(".local")) return h;
  const { address } = await lookup(h, { family: 4 });
  return address;
}

type Frame = {
  t: number; mode: string; fault: string | null; sim: boolean;
  brew_c: number; steam_c: number; brew_raw_c: number; steam_raw_c: number;
  setpoint_c: number; heater: number; pump_pct: number;
  weight_g: number; flow_gs: number;
};

const rows: Frame[] = [];
const target = await resolveHost(host);
console.log(`logging ws://${target}/ws for ${seconds}s -> ${outPath}`);

const ws = new WebSocket(`ws://${target}/ws`);
ws.onerror = () => { console.error(`cannot connect to ${target}`); process.exit(1); };

let lastPrint = 0;
ws.onmessage = (e) => {
  const f = JSON.parse(e.data as string) as Frame;
  rows.push(f);
  if (f.t - lastPrint >= 5000) {
    lastPrint = f.t;
    console.log(
      `  ${(f.t / 1000).toFixed(0).padStart(5)}s  brew=${f.brew_c.toFixed(2).padStart(6)}` +
      `  steam=${f.steam_c.toFixed(2).padStart(6)}  heater=${f.heater.toFixed(2)}` +
      `  ${f.mode}${f.fault ? "  FAULT=" + f.fault : ""}`
    );
  }
};

setTimeout(async () => {
  ws.close();
  if (rows.length === 0) { console.error("no frames captured"); process.exit(1); }

  const header = "t_ms,mode,fault,brew_c,steam_c,brew_raw_c,steam_raw_c,setpoint_c,heater,pump_pct,weight_g,flow_gs";
  const csv = [header, ...rows.map(r =>
    [r.t, r.mode, r.fault ?? "", r.brew_c, r.steam_c, r.brew_raw_c, r.steam_raw_c,
     r.setpoint_c, r.heater, r.pump_pct, r.weight_g, r.flow_gs].join(","))].join("\n");
  await Bun.write(outPath, csv + "\n");

  const dur = (rows.at(-1)!.t - rows[0].t) / 1000;
  console.log(`\n${rows.length} frames over ${dur.toFixed(1)}s = ${(rows.length / dur).toFixed(1)} Hz -> ${outPath}`);

  analyse(rows);
  process.exit(0);
}, seconds * 1000);

function analyse(r: Frame[]) {
  /* Sample-to-sample noise while the heater is off and nothing is changing —
   * this is what a derivative term would amplify. */
  /* Only TEMPORALLY ADJACENT pairs. Filtering to heater-off samples and then
   * diffing consecutive survivors compares readings 90 s apart across a heating
   * run and reports the whole temperature rise as one "jump" — which is exactly
   * the 18 C false alarm this produced on its first use. */
  const quiet = r.filter((x, i) => x.heater === 0 && i > 0 && r[i - 1].heater === 0
                                   && x.t - r[i - 1].t < 500);
  if (quiet.length > 20) {
    const d: number[] = [];
    for (let i = 1; i < quiet.length; i++) {
      if (quiet[i].t - quiet[i - 1].t < 500) d.push(Math.abs(quiet[i].brew_c - quiet[i - 1].brew_c));
    }
    d.sort((a, b) => a - b);
    console.log(`\nnoise (heater off, ${quiet.length} samples):`);
    console.log(`  median step ${d[d.length >> 1].toFixed(2)} C, p95 ${d[Math.floor(d.length * 0.95)].toFixed(2)} C, max ${d.at(-1)!.toFixed(2)} C`);
    if (d.at(-1)! > 2.0) {
      console.log(`  *** ${d.at(-1)!.toFixed(2)} C single-sample jump — investigate before trusting Kd ***`);
    }
  }

  /* Dead time and slope across the first heater-on transition. */
  const on = r.findIndex(x => x.heater > 0);
  if (on < 0) { console.log("\nheater never ran — no step response to fit"); return; }

  const base = r[on].brew_c;
  /* Require a SUSTAINED rise. A single quantisation tick up and back down is
   * not the plant responding, and on a 0.25 C-resolution sensor that happens. */
  const moved = r.findIndex((x, i) =>
    i > on && x.brew_c > base + 0.5 &&
    r.slice(i, Math.min(i + 20, r.length)).every(y => y.brew_c >= base + 0.25));
  if (moved < 0) { console.log("\nheater ran but brew never moved >0.5 C"); return; }

  const deadMs = r[moved].t - r[on].t;
  const end = Math.min(moved + 200, r.length - 1);           /* ~20 s of ramp */
  const slope = (r[end].brew_c - r[moved].brew_c) / ((r[end].t - r[moved].t) / 1000);

  console.log(`\nstep response (duty ${r[on].heater.toFixed(2)}):`);
  console.log(`  dead time      ${(deadMs / 1000).toFixed(2)} s   (heater on -> brew moves 0.5 C)`);
  console.log(`  slope          ${slope.toFixed(3)} C/s`);
  if (slope > 0) {
    console.log(`  implied mass   ${(850 * r[on].heater / slope).toFixed(0)} J/K`);
  }

  /* Overshoot after the heater stops — the number that rules out bang-bang. */
  const off = r.findIndex((x, i) => i > moved && x.heater === 0);
  if (off > 0) {
    const peak = Math.max(...r.slice(off).map(x => x.brew_c));
    console.log(`  overshoot      ${(peak - r[off].brew_c).toFixed(2)} C after cut at ${r[off].brew_c.toFixed(2)} C`);
  }
}
