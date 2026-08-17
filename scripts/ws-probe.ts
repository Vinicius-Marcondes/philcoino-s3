/* WebSocket telemetry probe.
 *
 *   bun scripts/ws-probe.ts [host]
 *
 * Checks the rate is ~10 Hz and that every field in docs/03-api.md is present
 * with the right type. websocat is not installed here; Bun is.
 */

const host = process.argv[2] ?? "philcoino.local";
const url = `ws://${host}/ws`;
const SECONDS = 5;

/* Mirrors the telemetry frame in docs/03-api.md. */
const SHAPE: Record<string, string> = {
  t: "number",
  mode: "string",
  fault: "object", // null, or a string when latched
  brew_c: "number",
  steam_c: "number",
  setpoint_c: "number",
  heater: "number",
  pump_pct: "number",
  weight_g: "number",
  flow_gs: "number",
  shot: "object",
};
const SHOT_SHAPE: Record<string, string> = {
  active: "boolean",
  elapsed_ms: "number",
  by: "string",
  target: "number",
};

let frameCount = 0;
let firstFrame: unknown = null;
const problems: string[] = [];

function checkShape(frame: Record<string, unknown>) {
  for (const [key, type] of Object.entries(SHAPE)) {
    if (!(key in frame)) {
      problems.push(`missing field: ${key}`);
      continue;
    }
    const actual = frame[key] === null ? "object" : typeof frame[key];
    if (actual !== type) {
      problems.push(`${key}: expected ${type}, got ${actual}`);
    }
  }
  for (const key of Object.keys(frame)) {
    if (!(key in SHAPE)) problems.push(`unexpected field: ${key}`);
  }

  const shot = frame.shot as Record<string, unknown> | undefined;
  if (shot) {
    for (const [key, type] of Object.entries(SHOT_SHAPE)) {
      if (!(key in shot)) {
        problems.push(`missing shot.${key}`);
      } else if (typeof shot[key] !== type) {
        problems.push(`shot.${key}: expected ${type}, got ${typeof shot[key]}`);
      }
    }
  }
}

console.log(`connecting to ${url} ...`);
const ws = new WebSocket(url);

ws.onopen = () => console.log(`connected, sampling for ${SECONDS}s`);

ws.onmessage = (e) => {
  frameCount++;
  if (frameCount === 1) {
    firstFrame = JSON.parse(e.data as string);
    console.log("first frame:", JSON.stringify(firstFrame, null, 2));
    checkShape(firstFrame as Record<string, unknown>);
  }
};

ws.onerror = () => {
  console.error(`FAILED to connect to ${url}`);
  console.error("check the board is powered, on the network, and that");
  console.error(`  curl http://${host}/api/state`);
  console.error("works first.");
  process.exit(1);
};

setTimeout(() => {
  const hz = frameCount / SECONDS;
  console.log(`\n${frameCount} frames in ${SECONDS}s = ${hz.toFixed(1)} Hz`);

  let ok = true;
  if (hz < 8 || hz > 12) {
    console.log(`RATE FAIL: expected ~10 Hz, got ${hz.toFixed(1)}`);
    ok = false;
  } else {
    console.log("rate OK");
  }

  if (problems.length) {
    console.log("\nCONTRACT MISMATCH vs docs/03-api.md:");
    for (const p of problems) console.log(`  - ${p}`);
    ok = false;
  } else if (firstFrame) {
    console.log("contract OK — all fields present with correct types");
  }

  process.exit(ok ? 0 : 1);
}, SECONDS * 1000);
