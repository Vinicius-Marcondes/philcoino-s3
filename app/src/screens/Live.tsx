import { SELECTABLE_MODES, type SelectableMode, type ShotPhase } from "../api/types";
import { Body, Button, Card, ErrorBanner, Header, Screen } from "../components/Common";
import { ShotChart } from "../components/ShotChart";
import { cx } from "../cx";
import { formatClock, formatDecimal, formatDuration } from "../format";
import { useChartPrefs } from "../store/chart";
import { useMachine } from "../store/machine";

/* The bar is scaled to the transducer's full scale rather than to the target,
 * so the reading does not silently rescale when the target changes. */
const PRESSURE_FULL_SCALE_BAR = 13.79;
/* Where the firmware's overpressure taper begins easing the pump off. Worth
 * colouring, because it is the point at which the machine stops doing what it
 * was asked and starts protecting itself. */
const PRESSURE_WARN_BAR = 10;

/** Explanations for the fault codes the firmware can latch. A bare code tells
 *  you nothing while standing at a machine that has stopped. */
const FAULTS: Record<string, string> = {
  tc_open_brew: "The bottom thermocouple is open circuit — check its connector.",
  tc_open_steam: "The top thermocouple is open circuit — check its connector.",
  tc_stale: "No valid sensor reading for over 2 seconds.",
  tc_implausible: "A sensor read an impossible value or jumped too far between samples.",
  overtemp_brew: "The bottom probe went over its ceiling.",
  overtemp_steam: "The top probe went over its 140 °C ceiling.",
  runaway: "Full power for two minutes with almost no temperature rise — the heat is not reaching the probe.",
  zc_lost: "Lost the mains zero-cross signal. Usually means the pump switch is off.",
  overpressure: "Line pressure stayed over the ceiling. Check the puck grind, the basket and the transducer.",
};

/** The fault line the operator reads, with the one figure that is not ours.
 *
 * `steam_forgotten` is the only fault whose text carries a firmware constant,
 * so it is the only one built rather than looked up: the limit arrives as
 * `steam_timeout_s` on the config payload, straight from SAFETY_STEAM_IDLE_MS.
 * Restating it here would mean this screen quietly lying the next time the
 * interlock is retimed.
 *
 * The wordless fallback covers firmware that predates the field — `./pc dev`
 * runs this UI against whatever is currently flashed.
 */
function faultText(code: string, steamTimeoutS: number | undefined): string {
  if (code === "steam_forgotten") {
    return steamTimeoutS
      ? `Steam mode was left on for ${formatDuration(steamTimeoutS)}.`
      : "Steam mode was left on too long.";
  }
  return FAULTS[code] ?? "The machine latched a fault and shut the heater off.";
}

/** One column of the shot timer. `live` highlights the phase running now.
 *
 * Its own component only so the three read identically; there is no state here
 * and nothing to memoise — the whole screen re-renders at 10 Hz regardless,
 * which is fine because it holds no text input to yank a caret out of.
 *
 * flex-1 rather than space-between, so the columns hold still as the digits
 * change instead of shuffling sideways every time one rolls over.
 */
function Clock({ label, ms, live }: { label: string; ms: number | undefined; live: boolean }) {
  return (
    <div className="flex flex-1 flex-col gap-0.5">
      <span className={cx("text-xs", live ? "text-accent" : "text-dim")}>{label}</span>
      <span className={cx("text-[22px] font-light tabular-nums", live ? "text-accent" : "text-text")}>
        {formatClock(ms ?? 0)}
      </span>
    </div>
  );
}

/** What the machine is doing right now, in words.
 *
 * The soak is the reason this exists. During it the pump is off and the
 * pressure is falling on purpose, which from the outside is indistinguishable
 * from a machine that has stopped working — so it says so.
 */
const PHASE_TEXT: Record<ShotPhase, string> = {
  idle: "",
  preinfusion: "wetting the puck",
  soak: "soaking — pump off",
  extracting: "extracting",
  done: "",
};

function Bar({
  label,
  value,
  pct,
  fill,
}: {
  label: string;
  value: string;
  pct: number;
  /* A background class rather than a colour string: the palette lives in CSS
   * now and nothing here should be reading hex values. */
  fill: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between">
        <span className="text-[13px] text-dim">{label}</span>
        <span className="text-[13px] tabular-nums">{value}</span>
      </div>
      <div className="h-2 overflow-hidden rounded bg-line">
        <div
          className={cx("h-2 rounded", fill)}
          style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
        />
      </div>
    </div>
  );
}

export function Live() {
  const tel = useMachine((x) => x.telemetry);
  const cfg = useMachine((x) => x.config);
  const setMode = useMachine((x) => x.setMode);
  const startShot = useMachine((x) => x.startShot);
  const stopShot = useMachine((x) => x.stopShot);
  const clearFault = useMachine((x) => x.clearFault);
  const cooldown = useMachine((x) => x.cooldown);
  const graphOn = useChartPrefs((s) => s.enabled);

  const n = (v: number | undefined | null, dp = 1) => formatDecimal(v, dp);

  const shot = tel?.shot;
  /* Older firmware sends no `phase`. Falling back to "idle" keeps the timer
   * rendering rather than throwing on a missing field — `./pc dev` runs the new
   * UI against whatever is currently flashed. */
  const phase: ShotPhase = shot?.phase ?? "idle";

  /* A latched fault replaces the whole screen. No partial UI, and no ambiguity
   * about whether the machine is live. */
  if (tel?.fault) {
    return (
      <Screen>
        <Header />
        <Body>
          <Card>
            <span className="text-[28px] font-bold text-bad">{tel.fault}</span>
            <p className="text-[15px]/[21px]">{faultText(tel.fault, cfg?.steam_timeout_s)}</p>
            <p className="text-[15px]/[21px] text-dim">
              The heater and pump are off. If the cause is still present it will latch again
              immediately, which means the fault is real rather than stale.
            </p>
            <span className="text-sm tabular-nums text-dim">
              brew {n(tel.brew_c, 2)} °C   steam {n(tel.steam_c, 2)} °C
            </span>
            <Button label="Clear fault" tone="danger" onClick={clearFault} />
          </Card>
        </Body>
      </Screen>
    );
  }

  const mode = tel?.mode ?? "idle";
  const busy = mode === "cooldown" || mode === "manual";
  const tooHotToBrew = (tel?.brew_c ?? 0) > (cfg?.brew_setpoint_c ?? 93) + 10;
  /* undefined (no frame yet) and null (no sensor) both read as "no number". */
  const bar = tel?.pressure_bar ?? null;
  const target = tel?.pressure_target_bar ?? 0;

  return (
    <Screen>
      <Header />
      <ErrorBanner />
      <Body>
        <Card>
          <span className="text-[68px] font-extralight tabular-nums">
            {n(tel?.brew_c, 1)}
            <span className="text-2xl font-normal"> °C</span>
          </span>
          <span className="text-sm tabular-nums text-dim">setpoint {n(tel?.setpoint_c, 1)} °C</span>
          <span className={cx("text-xl tabular-nums", mode === "steam" ? "text-hot" : "text-dim")}>
            {n(tel?.steam_c, 1)} °C steam
          </span>
          {/* Only while steaming, and only when the feature is on: a session
              budget of 0 s used means it has not been enabled. The pump reads
              3 % on the bar below during a dose, which is easy to miss. */}
          {mode === "steam" && (cfg?.steam_fill_pct ?? 0) > 0 ? (
            <span className={cx("text-xl tabular-nums", tel?.steam_fill ? "text-accent" : "text-dim")}>
              {tel?.steam_fill ? "filling" : "fill idle"} · {n(tel?.steam_fill_s, 0)} of{" "}
              {n(cfg?.steam_fill_max_s, 0)} s used
            </span>
          ) : null}
        </Card>

        <Card>
          <Bar
            label="heater"
            value={`${Math.round((tel?.heater ?? 0) * 100)}%`}
            pct={(tel?.heater ?? 0) * 100}
            fill="bg-hot"
          />
          <Bar label="pump" value={`${tel?.pump_pct ?? 0}%`} pct={tel?.pump_pct ?? 0} fill="bg-accent" />
          {/* null means the transducer is not reporting. Show that as "—"
              rather than 0 bar: a machine at rest also reads 0, and the two
              must not look the same. It is a state, not an error, so no
              banner — the machine is still perfectly usable open-loop. */}
          <Bar
            label={target > 0 ? `pressure → ${n(target, 1)} bar` : "pressure"}
            value={bar === null ? "—" : `${n(bar, 1)} bar`}
            pct={bar === null ? 0 : (bar / PRESSURE_FULL_SCALE_BAR) * 100}
            fill={bar !== null && bar > PRESSURE_WARN_BAR ? "bg-hot" : "bg-accent"}
          />
        </Card>

        <Card>
          <div className="flex items-baseline justify-between">
            <span className="text-[34px] font-light tabular-nums">{n(tel?.weight_g, 2)} g</span>
            {/* Shrinks and right-aligns so a long phase name wraps under itself
                rather than pushing the weight off the left edge on a narrow
                phone. */}
            {PHASE_TEXT[phase] ? (
              <span className="shrink text-right text-sm tabular-nums text-accent">
                {PHASE_TEXT[phase]}
              </span>
            ) : null}
          </div>

          {/* The split, straight from telemetry — no setInterval and no
              Date.now() anywhere in this app. The firmware owns the clock, it
              publishes at 10 Hz, and it FREEZES these three at the ending, so
              the finished shot's times stay on screen instead of blanking to
              0:00 at the one moment they are worth reading. */}
          <div className="flex border-t border-line pt-2.5">
            <Clock
              label="pre-infusion"
              ms={shot?.preinfusion_ms}
              live={phase === "preinfusion" || phase === "soak"}
            />
            <Clock label="extraction" ms={shot?.extraction_ms} live={phase === "extracting"} />
            <Clock label="total" ms={shot?.elapsed_ms} live={false} />
          </div>

          {shot?.active ? (
            <span className="text-sm tabular-nums text-dim">
              {n(shot.delivered_g, 2)} g delivered → {n(shot.target, 1)} g   {n(tel?.flow_gs, 1)} g/s
              {shot.disturbed ? "   ⚠ scale disturbed" : ""}
            </span>
          ) : (
            <span className="text-sm tabular-nums text-dim">
              last shot: {shot?.last_end ?? "none"}
              {shot && shot.last_end !== "none" ? `   ${n(shot.net_g, 1)} g in the cup` : ""}
            </span>
          )}
        </Card>

        {/* Below the numbers, not instead of them: the readouts above are what
            you glance at with a cup in your hand, and the curve is what you
            read afterwards or screenshot. Mounted only when the graph is on,
            so it costs nothing when it is off. */}
        {graphOn ? (
          <Card>
            <ShotChart />
          </Card>
        ) : null}

        <div className="flex shrink-0 gap-2">
          {SELECTABLE_MODES.map((m: SelectableMode) => {
            const isActive = mode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                disabled={busy}
                className={cx(
                  "flex-1 rounded-[10px] border border-line py-3 text-[15px] font-semibold",
                  isActive ? "bg-accent text-white" : "bg-card text-text",
                  busy && "opacity-40",
                )}
              >
                {m}
              </button>
            );
          })}
        </div>

        {mode === "cooldown" ? (
          <Card>
            <p className="text-sm">
              Cooling the boiler back to brew temperature. The pump is running and the heater is
              off.
            </p>
          </Card>
        ) : null}

        {/* Single-boiler machines have to flush to get from steam temperature
            back to brew. Offered whenever the boiler is well above setpoint,
            not only straight after steaming. */}
        {tooHotToBrew && !shot?.active && mode !== "cooldown" ? (
          <Button label="Cool down for brewing" onClick={() => void cooldown()} />
        ) : null}

        <Button
          big
          label={shot?.active ? "STOP" : "START SHOT"}
          tone={shot?.active ? "danger" : "go"}
          disabled={!shot?.active && mode !== "brew"}
          onClick={() => void (shot?.active ? stopShot() : startShot())}
        />
        {!shot?.active && mode !== "brew" ? (
          <span className="text-center text-[13px] text-dim">Switch to brew to pull a shot.</span>
        ) : null}
      </Body>
    </Screen>
  );
}
