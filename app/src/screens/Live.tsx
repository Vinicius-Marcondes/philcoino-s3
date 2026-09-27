import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { SELECTABLE_MODES, type SelectableMode, type ShotPhase } from "../api/types";
import { Body, Button, Card, ErrorBanner, Header, Screen } from "../components/Common";
import { RecipeSelector } from "../components/RecipeSelector";
import { ShotChart } from "../components/ShotChart";
import { cx } from "../cx";
import { formatClock, formatDecimal, formatDuration } from "../format";
import { downloadShotCsv } from "../shotCsv";
import { hasCompletedShot, subscribeChart, useChartPrefs } from "../store/chart";
import { useMachine } from "../store/machine";
import { useRecipes } from "../store/recipes";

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

/** Roughly what uPlot's key costs below the plot, at the compacted size in
 *  index.css. Reserved rather than measured: measuring it would mean sizing the
 *  chart from something the chart itself renders, and a couple of spare pixels
 *  in landscape is cheaper than that feedback loop. */
const LEGEND_ALLOWANCE_PX = 64;

/** Tallest the expanded plot may be, as a fraction of its own width.
 *
 * A shot graph is a time series, and time is the axis that wants room. Given
 * the whole of a portrait phone the plot came out 366 wide by 663 tall, which
 * spends two thirds of the canvas on empty headroom above the pressure curve
 * and crushes every trace into the bottom fifth — MORE pixels and a worse
 * chart. Capping the aspect keeps it around 330 px there, still two thirds
 * taller than the inline card, and landscape is unaffected because the width
 * is the binding constraint that way round. */
const MAX_ASPECT = 0.9;

/** The live numbers inside the expanded chart, subscribing on their own.
 *
 * Its own component for the reason LiveWeight in screens/Scale.tsx is: the
 * overlay must not re-render at 10 Hz, because ShotChart is its child and the
 * whole point of that component is that a running shot never re-renders it.
 *
 * `stacked` is for the side-by-side layout, where the control column is far too
 * narrow for one line and the numbers would wrap mid-figure.
 */
function ExpandedStatus({ stacked }: { stacked: boolean }) {
  const delivered = useMachine((s) => s.telemetry?.shot?.delivered_g);
  const active = useMachine((s) => s.telemetry?.shot?.active);
  const machineTarget = useMachine((s) => s.telemetry?.shot?.target);
  const elapsed = useMachine((s) => s.telemetry?.shot?.elapsed_ms);
  /* Before a shot starts the machine's figure is the LAST shot's target, while a
   * selected recipe carries its own and is what will actually run. This overlay
   * holds a full start control, so the operator can begin a shot without ever
   * passing the recipe card that shows the other number — showing one target and
   * starting a shot for another is exactly what that control makes reachable. */
  const pending = useRecipes((s) => s.recipes.find((r) => r.id === s.selected)?.target_g);
  const target = active ? machineTarget : pending ?? machineTarget;

  if (stacked) {
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-[26px] font-light leading-none tabular-nums">
          {formatDecimal(delivered, 1)}
          <span className="text-sm font-normal text-dim"> / {formatDecimal(target, 0)} g</span>
        </span>
        <span className="text-lg font-light tabular-nums text-dim">{formatClock(elapsed)}</span>
      </div>
    );
  }

  return (
    <span className="text-[13px] tabular-nums text-dim">
      {formatDecimal(delivered, 2)} g → {formatDecimal(target, 1)} g   {formatClock(elapsed)}
    </span>
  );
}

/** The chart, full screen.
 *
 * A fixed overlay rather than the Fullscreen API: iOS Safari does not implement
 * requestFullscreen on anything but a video, and this panel is used on a phone
 * more than anywhere else. Being `fixed` it also escapes App's max-w-lg column,
 * so turning the phone sideways gives a genuinely wide trace.
 *
 * LANDSCAPE PUTS THE CONTROLS BESIDE THE CHART, not under it. Stacking them
 * spends the scarce dimension on chrome: sideways a phone has ~370 px of height
 * and close to a thousand of width, so a full-width button across the bottom
 * costs a fifth of the plot to buy horizontal space nothing needed. Beside it,
 * the column is free — the chart could not have used that width for anything.
 */
function ShotChartOverlay({ onClose }: { onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(240);
  /* Controls beside the chart rather than under it. Keyed off the shape of the
   * viewport rather than a media query, because what decides it is which
   * dimension the chart is short of. */
  const [side, setSide] = useState(false);
  /* True when the aspect cap bound the height rather than the viewport did —
   * which is exactly the portrait case, and the case where turning the phone
   * buys a genuinely better chart. */
  const [narrow, setNarrow] = useState(false);

  /* Both are low-cardinality, so this re-renders when a shot starts or ends or
   * the mode changes, and at no other time. Anything that ticks lives in
   * ExpandedStatus — this component is ShotChart's parent, and the whole point
   * of that component is that a running shot never re-renders it. */
  const active = useMachine((s) => s.telemetry?.shot?.active ?? false);
  const mode = useMachine((s) => s.telemetry?.mode ?? "idle");
  const startShot = useMachine((s) => s.startShot);
  const stopShot = useMachine((s) => s.stopShot);

  /* The same rule the button on Live follows: a shot can only be started from
   * brew mode. Stopping is never gated — whatever the machine thinks it is
   * doing, stop must work. */
  const canStart = mode === "brew";

  /* A finished shot is in the buffer, so there is something to save.
   *
   * useSyncExternalStore over the SAME listener the chart draws from, rather
   * than a second subscription or a store: the getter returns a boolean, which
   * is what makes it safe here — chartSnapshot() would hand back a fresh object
   * every call and spin forever. This is the only thing in the overlay that
   * re-renders on a chart event, and it does so twice a shot. */
  const finished = useSyncExternalStore(subscribeChart, hasCompletedShot);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* 1.3 rather than 1.0, so a nearly-square window does not flip layout on a
   * few pixels of resize. */
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSide(el.clientWidth > el.clientHeight * 1.3));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* Observed on the WRAPPER, which is flex-1 and therefore sized by the layout
   * rather than by its contents. Observing the chart's own holder instead would
   * feed the chart's height back into itself. */
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const room = el.clientHeight - LEGEND_ALLOWANCE_PX;
      const capped = el.clientWidth * MAX_ASPECT;
      setHeight(Math.max(140, Math.min(room, capped)));
      setNarrow(capped < room);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const control = (
    <button
      type="button"
      onClick={() => void (active ? stopShot() : startShot())}
      disabled={!active && !canStart}
      className={cx(
        "shrink-0 rounded-xl text-center font-bold tracking-wide text-white",
        "transition-opacity active:opacity-75 disabled:opacity-35",
        active ? "bg-bad" : "bg-ok",
        /* Beside the chart it is tall rather than wide, which is the better
           shape for a thumb holding a phone sideways. Bounded, not flex-1:
           letting it take the whole column made a 700 px button, which is not
           a bigger target so much as a wall. */
        side ? "min-h-[130px] max-h-[220px] flex-1 text-xl" : "mt-2 py-3.5 text-lg",
      )}
    >
      {active ? "STOP" : "START SHOT"}
    </button>
  );

  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-[13px] font-semibold text-accent"
    >
      close
    </button>
  );

  /* Only once a shot has finished, because a file saved mid-extraction is half
     a shot that looks exactly like a whole one.

     Shaped like `close` and NOT like `control`: it is chrome, it touches
     nothing on the machine, and a third button in the START/STOP idiom would
     invite exactly one wrong tap. It also appears at the instant a shot ends,
     which is a moment a thumb may already be moving toward STOP — so in both
     layouts it goes at the opposite end from that button, never beside it.

     The file is the only thing here that outlives the page, and it outlives it
     by leaving: nothing is stored on the machine or in the browser. */
  const saveButton = finished ? (
    <button
      type="button"
      onClick={downloadShotCsv}
      className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-[13px] font-semibold text-accent"
    >
      save CSV
    </button>
  ) : null;

  const status = active ? (
    <ExpandedStatus stacked={side} />
  ) : (
    <span className="text-[13px] text-dim">
      {canStart ? "ready" : "switch to brew to pull a shot"}
    </span>
  );

  return (
    <div
      ref={root}
      className={cx(
        "fixed inset-0 z-50 flex bg-bg px-3",
        "pt-[calc(0.5rem+env(safe-area-inset-top))] pb-[calc(0.5rem+env(safe-area-inset-bottom))]",
        side ? "flex-row gap-3" : "flex-col",
      )}
    >
      {/* Portrait keeps the header row; sideways it moves into the column. */}
      {side ? null : (
        <div className="flex shrink-0 items-center gap-3 pb-1">
          {/* min-w-0 is what lets the status line yield instead of pushing the
              buttons off the right edge once there are two of them. */}
          <div className="min-w-0 flex-1 truncate">{status}</div>
          {saveButton}
          {closeButton}
        </div>
      )}

      {/* Centred, because the aspect cap above means the plot does not always
          fill this box — better balanced than pinned to the top with the slack
          all in one place. */}
      <div ref={area} className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden">
        {/* The waiting-for-a-shot paragraph is suppressed beside the chart: the
            column already says it, and two wrapped lines were enough to push
            the plot past this box and clip its bottom axis. */}
        <ShotChart height={height} waitingHint={!side} />
        {/* Only where rotating actually helps. Portrait is the weaker
            orientation for a time series and the cap admits it rather than
            filling the height with empty headroom; saying so is more use than
            leaving the reader to work it out. */}
        {narrow && !side ? (
          <span className="pt-3 text-center text-xs text-dim">
            Turn the phone sideways for a wider trace.
          </span>
        ) : null}
      </div>

      {/* The part of this overlay that is not cosmetic, and the reason it is a
          control surface rather than a viewer: sideways with the chart full
          screen is a good place to WATCH a shot, so it has to be a place you can
          run one from too. Otherwise you start a shot, expand, and then have to
          collapse it again to stop.

          Deliberately mirrors the button on Live rather than reimplementing it —
          same label, same tone, same brew-mode gate. Two stop controls that
          behaved differently would be worse than one.

          Always mounted, not only during a shot: a control that appears when the
          machine changes state moves the thing under your thumb at the exact
          moment you are reaching for it. */}
      {side ? (
        <div className="flex w-[152px] shrink-0 flex-col gap-3">
          {closeButton}
          {status}
          {saveButton}
          {/* Pushes the control to the bottom of the column, where a thumb
              holding a phone sideways already is — and keeps `save CSV` up at
              the top, clear of it. */}
          <div className="min-h-0 flex-1" />
          {control}
        </div>
      ) : (
        control
      )}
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
  const [expanded, setExpanded] = useState(false);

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
        <RecipeSelector />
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
          {/* pump_applied_pct, not pump_pct. The latter is what the PHASE
              commanded, which under pressure control sits flat at the
              configured percentage while the loop modulates around it — a bar
              that reads a steady 80 % through a shot the loop is actively
              throttling is worse than no bar at all. */}
          <Bar
            label="pump"
            value={`${tel?.pump_applied_pct ?? 0}%`}
            pct={tel?.pump_applied_pct ?? 0}
            fill="bg-accent"
          />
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

          {/* The split, straight from telemetry. No setInterval and no
              Date.now() behind a single rendered number — the one Date in this
              client names a downloaded file and is read by nothing, see
              shotCsv.ts. The firmware owns the clock, it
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

        {/* The graph is NOT on this screen any more, only behind this button.
            Two passes went into making an inline card readable on a phone and
            the honest answer was that nobody read it there — the overlay is
            where a shot gets looked at, sideways, which is why that is where
            the legend, the aspect cap and the START/STOP control all ended up.
            A 280 px strip of chrome on the one screen that has to stay
            glanceable with a cup in the other hand was not worth its space.

            Nothing is lost by not drawing: the recorder in store/chart.ts
            subscribes at module scope, so it runs whether or not a chart is
            mounted. Open this ten seconds into an extraction and the curve is
            there from t = 0.

            Shaped like the mode buttons below rather than like a Card, so it
            joins a family that already exists — but in the accent colour, which
            is what stops it reading as a fourth mode. */}
        {graphOn ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="shrink-0 rounded-[10px] border border-line bg-card py-3 text-[15px] font-semibold text-accent"
          >
            shot graph
          </button>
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

      {graphOn && expanded ? <ShotChartOverlay onClose={() => setExpanded(false)} /> : null}
    </Screen>
  );
}
