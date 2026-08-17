/* Pull one shot and report what actually landed in the cup.
 *
 *   bun scripts/shot.ts [host] [target_g]
 *
 * Starts a shot, follows it at 4 Hz, then WAITS FOR THE DRIP TO SETTLE before
 * reporting. That last part is the point: the pump stopping is not the coffee
 * stopping, and the gap between the two is what stop_lead_g exists to cancel.
 * A script that printed the weight at shutoff would make a badly tuned machine
 * look perfect.
 *
 * Ctrl-C stops the shot at the machine, not just this process.
 */

import { lookup } from "node:dns/promises";

const host = process.argv[2] ?? "philcoino-s3.local";
const target = Number(process.argv[3] ?? 30);

if (!Number.isFinite(target) || target <= 0 || target > 200) {
  console.error("usage: bun scripts/shot.ts [host] [target_g 1-200]");
  process.exit(1);
}

async function resolveHost(h: string) {
  if (!h.endsWith(".local")) return h;
  return (await lookup(h, { family: 4 })).address;
}
const base = `http://${await resolveHost(host)}`;

const get = async () => (await fetch(`${base}/api/state`)).json() as Promise<any>;
const post = async (p: string, b?: unknown) => {
  const r = await fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const before = await get();
if (before.fault) {
  console.error(`fault latched: ${before.fault} — clear it first`);
  process.exit(1);
}
if (before.mode !== "brew") {
  console.error(`mode is "${before.mode}" — the machine must be in brew mode`);
  process.exit(1);
}

const start = await post("/api/shot/start", { by: "weight", target });
if (start.status !== 200) {
  console.error(`start refused (${start.status}): ${start.body.error ?? "?"}`);
  process.exit(1);
}

console.log(`target ${target.toFixed(1)} g, pump cuts at ${start.body.stop_at.toFixed(1)} g`);
if (!start.body.temp_ok) {
  console.log(`  WARNING: ${start.body.warning} (brew ${before.brew_c} C, setpoint ${before.setpoint_c} C)`);
}
console.log("");

let stopped = false;
const stop = async () => {
  if (stopped) return;
  stopped = true;
  await post("/api/shot/stop");
  console.log("\nshot stopped");
};
process.on("SIGINT", async () => { await stop(); process.exit(130); });

/* Follow it. The 60 s abort bounds the machine; this bound only stops the
 * script from hanging if telemetry dies. */
let s = await get();
const deadline = Date.now() + 75_000;
while (s.shot.active && Date.now() < deadline) {
  await sleep(250);
  s = await get();
  process.stdout.write(
    `\r  ${(s.shot.elapsed_ms / 1000).toFixed(1)}s  ` +
    `${s.shot.delivered_g.toFixed(2)} g  ` +
    `pump ${String(s.pump_pct).padStart(2)}%  ` +
    `brew ${s.brew_c.toFixed(2)} C  heater ${(s.heater * 100).toFixed(0)}%   `);
}

/* delivered_g FREEZES when the shot ends, so reading it now gives the weight at
 * the cut. net_g keeps tracking the scale, which is what the drip lands on.
 * Deriving both from delivered_g would report a drip of exactly 0.00 g every
 * time and make a badly tuned machine look perfect. */
s = await get();
const atCut = s.shot.delivered_g;
console.log(`\n\nended: ${s.shot.last_end}  cut at ${atCut.toFixed(2)} g` +
            (s.shot.disturbed ? "   (DISTURBED — the scale was knocked)" : ""));

if (s.shot.last_end !== "target") {
  console.log("(not a normal ending — see docs/03-api.md for what each one means)");
}

/* Let it drip. This is the measurement that matters. */
process.stdout.write("waiting 15 s for the drip to settle");
for (let i = 0; i < 15; i++) { await sleep(1000); process.stdout.write("."); }
console.log("");

const settled = (await get()).shot.net_g;
const drip = settled - atCut;
const err = settled - target;

console.log(`
  cut at      ${atCut.toFixed(2)} g
  settled at  ${settled.toFixed(2)} g
  drip        ${drip.toFixed(2)} g
  target      ${target.toFixed(2)} g
  ERROR       ${err >= 0 ? "+" : ""}${err.toFixed(2)} g`);

/* The whole point of the milestone: is the allowance right for THIS machine
 * with a puck in, rather than for the free-flow rig it was measured on? */
const cfg = await (await fetch(`${base}/api/config`)).json() as any;
const suggested = Math.max(0, Math.min(20, cfg.stop_lead_g + err));
if (Math.abs(err) > 0.5) {
  console.log(`\n  stop_lead_g is ${cfg.stop_lead_g.toFixed(2)}; ${err > 0 ? "over" : "under"}shot by ${Math.abs(err).toFixed(2)} g.`);
  console.log(`  try:  curl -X PATCH -H 'content-type: application/json' \\`);
  console.log(`             -d '{"stop_lead_g":${suggested.toFixed(2)}}' ${base}/api/config`);
} else {
  console.log(`\n  within 0.5 g — stop_lead_g of ${cfg.stop_lead_g.toFixed(2)} is good for this flow rate.`);
}
