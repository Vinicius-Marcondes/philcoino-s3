/* Single short pump pulse, for finding the flow threshold safely.
 *
 *   bun scripts/pump-step.ts [host] <pct> [seconds]
 *
 * ONE level, ONE short pulse, then off. Deliberately not a ramp.
 *
 * The first version of this was an automated 7-step ramp holding each level
 * for 6 s — 42 s of continuous pumping, which put 350 ml through the machine
 * before anyone could react, and had to be stopped by hand at the pump switch.
 * A vibratory pump moves ~7 ml/s, so any unattended sequence empties a tank
 * fast. Run one level, look, decide, run the next.
 *
 * Default 3 s is about 20 ml.
 */

import { lookup } from "node:dns/promises";

const host = process.argv[2] ?? "philcoino-s3.local";
const pct = Number(process.argv[3]);
const seconds = Math.min(Number(process.argv[4] ?? 3), 8);   // hard cap

if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
  console.error("usage: bun scripts/pump-step.ts [host] <pct 0-100> [seconds, max 8]");
  process.exit(1);
}

async function resolveHost(h: string) {
  if (!h.endsWith(".local")) return h;
  return (await lookup(h, { family: 4 })).address;
}
const base = `http://${await resolveHost(host)}`;

const get = async () => (await fetch(`${base}/api/state`)).json() as Promise<any>;
const post = async (p: string, b: unknown) =>
  (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" },
                           body: JSON.stringify(b) })).status;

const before = await get();
if (before.fault) {
  console.error(`fault latched: ${before.fault} — clear it first`);
  process.exit(1);
}

console.log(`pump ${pct}% for ${seconds}s (~${Math.round(seconds * 7)} ml)`);
await post("/api/pump", { pct });

let stopped = false;
const stop = async () => {
  if (stopped) return;
  stopped = true;
  await post("/api/pump", { pct: 0 });
  console.log("pump off");
};
/* Ctrl-C must stop the pump, not just kill the script. */
process.on("SIGINT", async () => { await stop(); process.exit(130); });

await new Promise((r) => setTimeout(r, 500));
console.log(`  reported ${(await get()).pump_pct}%`);
await new Promise((r) => setTimeout(r, seconds * 1000));
await stop();

const after = await get();
console.log(`fault: ${after.fault ?? "none"}`);
console.log("\nDid water flow, or did the pump only buzz?");
