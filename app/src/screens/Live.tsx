import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { SELECTABLE_MODES, type SelectableMode, type ShotPhase } from "../api/types";
import {
  Bar,
  Body,
  Button,
  Card,
  Chip,
  ErrorBanner,
  Header,
  Hint,
  Screen,
  Segmented,
} from "../components/Common";
import * as I from "../components/Icons";
import { RecipeSelector } from "../components/RecipeSelector";
import { ShotChart } from "../components/ShotChart";
import { cx } from "../cx";
import { formatClock, formatDecimal, formatDuration } from "../format";
import { journal, linked } from "../api/journal";
import { buildShotCsv, downloadShotCsv, shotFilename } from "../shotCsv";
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
      <span className={cx("label text-[10px]", live && "text-accent")}>{label}</span>
      <span className={cx("font-mono text-[22px] tabular-nums", live ? "text-accent" : "text-text")}>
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
        <span className="font-mono text-[30px] font-light leading-none tracking-[-0.03em] tabular-nums">
          {formatDecimal(delivered, 1)}
          <span className="text-[13px] font-normal tracking-normal text-dim"> / {formatDecimal(target, 0)} g</span>
        </span>
        <span className="font-mono text-lg tabular-nums text-dim">{formatClock(elapsed)}</span>
      </div>
    );
  }

  return (
    <span className="font-mono text-[13px] tabular-nums text-dim">
      {formatDecimal(delivered, 2)} g → {formatDecimal(target, 1)} g   {formatClock(elapsed)}
    </span>
  );
}

/** The chart, full screen.
 *
 * A fixed overlay rather than the Fullscreen API: iOS Safari does not implement
 * requestFullscreen on anything but a video, and this panel is used on a phone
 * more than anywhere else. Being `fixed` it also escapes the screens' centred
 * column, so turning the phone sideways gives a genuinely wide trace.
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
  const link = useRecipes((x) => x.link);
  const [upload, setUpload] = useState<{ state: "busy" | "done" | "dupe" | "error"; text?: string } | null>(null);
  /* Cleared when the buffer stops holding a finished shot — the next start
   * edge — so a new shot's button does not report the last one's "uploaded". */
  useEffect(() => {
    if (!finished) setUpload(null);
  }, [finished]);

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
        "shrink-0 rounded-2xl text-center font-semibold tracking-[0.04em]",
        "transition-opacity active:opacity-80 disabled:opacity-35",
        active ? "bg-stop text-stop-ink ring-4 ring-bad/10" : "bg-go text-go-ink",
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
      className="shrink-0 rounded-[10px] border border-line-strong bg-card px-3 py-1.5 text-[13px] font-medium text-text"
    >
      Close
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
      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-line-strong bg-card px-3 py-1.5 text-[13px] font-medium text-text"
    >
      <I.Download size={13} />
      Save CSV
    </button>
  ) : null;

  /* The same bytes save CSV writes, sent through the same ingest path as a file
     dropped on the journal — so an upload and a download cannot disagree, and
     pressing it twice reports the duplicate the journal's sha256 finds. It
     keeps nothing: like the download, the file outlives the page by leaving.
     Shaped and placed like save CSV, for the same reasons. */
  const mine = upload;
  const uploadButton = finished && linked(link) ? (
    <button
      type="button"
      disabled={mine?.state === "busy"}
      title={mine?.state === "error" ? mine.text : undefined}
      onClick={() => {
        /* Named at the press, exactly as the download is: shotFilename() reads
         * the clock, and the file name is the journal's only record of when. */
        setUpload({ state: "busy" });
        journal
          .uploadShot(link, buildShotCsv(), shotFilename())
          .then((r) => {
            const row = r.results[0];
            if (row?.outcome === "error") setUpload({ state: "error", text: row.message ?? "the journal could not read it" });
            else setUpload({ state: row?.outcome === "duplicate" ? "dupe" : "done" });
          })
          .catch((e: unknown) => setUpload({ state: "error", text: e instanceof Error ? e.message : "upload failed" }));
      }}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[10px] border bg-card px-3 py-1.5 text-[13px] font-medium disabled:opacity-60",
        mine?.state === "error" ? "border-hot text-hot-ink" : "border-line-strong text-text",
      )}
    >
      <I.Upload size={13} />
      {mine === null
        ? "Upload shot"
        : mine.state === "busy"
          ? "Uploading…"
          : mine.state === "done"
            ? "Uploaded"
            : mine.state === "dupe"
              ? "Already in journal"
              : "Retry upload"}
    </button>
  ) : null;

  const status = active ? (
    <ExpandedStatus stacked={side} />
  ) : mine?.state === "error" ? (
    /* A phone has no hover, so the reason cannot live only in a tooltip. */
    <span className="text-[13px] text-hot-ink">Upload failed: {mine.text}</span>
  ) : (
    <span className="text-[13px] text-dim">
      {canStart ? "Ready" : "Switch to brew to pull a shot"}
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
          {uploadButton}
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
          {uploadButton}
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
        <Header right={<Chip tone="bad" solid>Fault</Chip>} />
        <div className="h-1 shrink-0 bg-bad" />
        <Body>
          <div className="flex flex-col gap-3 pt-3">
            <span className="flex size-[52px] items-center justify-center rounded-2xl bg-bad/10 text-bad-ink">
              <I.Warning size={26} />
            </span>
            <span className="font-mono text-[13px] uppercase tracking-[0.06em] text-bad-ink">
              {tel.fault}
            </span>
            <p className="text-[24px] font-semibold leading-tight tracking-[-0.02em]">
              {faultText(tel.fault, cfg?.steam_timeout_s)}
            </p>
          </div>
          {/* The figures, read live rather than asserted: the firmware has cut
              the heater and pump, and this shows that it actually did. */}
          <Card>
            <dl className="-my-1 divide-y divide-line">
              <Row label="Heater" value={`${Math.round((tel.heater ?? 0) * 100)}%`} />
              <Row label="Pump" value={`${tel.pump_applied_pct ?? 0}%`} />
              <Row label="Brew" value={`${n(tel.brew_c, 2)} °C`} />
              <Row label="Steam" value={`${n(tel.steam_c, 2)} °C`} />
            </dl>
          </Card>
          <Hint>
            The heater and pump are off. If the cause is still present it will latch again
            immediately, which means the fault is real rather than stale.
          </Hint>
        </Body>
        {/* In the slot START/STOP holds on every other screen state. */}
        <Pinned>
          <Button big label="Clear fault" tone="danger" onClick={clearFault} />
        </Pinned>
      </Screen>
    );
  }

  const mode = tel?.mode ?? "idle";
  const busy = mode === "cooldown" || mode === "manual";
  const steam = mode === "steam";
  /* Single-boiler machines have to flush to get from steam temperature back to
   * brew. Offered whenever the boiler is well above setpoint, not only straight
   * after steaming. */
  const tooHotToBrew = (tel?.brew_c ?? 0) > (cfg?.brew_setpoint_c ?? 93) + 10;
  const bar = tel?.pressure_bar ?? null;
  const target = tel?.pressure_target_bar ?? 0;
  const active = shot?.active ?? false;

  /* What the header says the machine is doing. Running a shot is the loud one,
   * solid accent, because it is the state in which a glance matters most. */
  const status = active ? (
    <Chip solid>Shot running</Chip>
  ) : steam ? (
    <Chip tone="hot">Steam</Chip>
  ) : mode === "brew" ? (
    <Chip>Brew</Chip>
  ) : mode === "cooldown" ? (
    <Chip tone="dim">Cooling down</Chip>
  ) : (
    <Chip tone="dim">{mode === "manual" ? "Manual" : "Idle"}</Chip>
  );


  return (
    <Screen>
      <Header right={status} />
      <ErrorBanner />
      <Body wide>
        {/* Two columns from md up: readouts on the left, the things you set and
            press on the right, under which the pinned control sits. Each column
            stacks on its own, so a tall card on one side leaves no hole in the
            other. On a phone the two wrappers are `display: contents` and the
            cards fall into one column in the order a shot is made —
            temperature, recipe, the live bars, the shot, the mode — which is
            what the order-* classes spell out. */}
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-4">
          <div className="contents md:flex md:min-w-0 md:flex-1 md:flex-col md:gap-4">
          <Card className={cx("order-1 items-center text-center md:order-none", steam && "border-t-[3px] border-t-hot")}>
            <span className={cx("label", steam && "text-hot-ink")}>{steam ? "Steam" : "Brew"}</span>
            <span
              className={cx(
                "font-mono text-[68px] font-light leading-none tracking-[-0.04em] tabular-nums sm:text-[72px]",
                steam && "text-hot-ink",
              )}
            >
              {n(steam ? tel?.steam_c : tel?.brew_c, 1)}
              <span className="ml-1 text-2xl tracking-normal text-dim">°C</span>
            </span>
            <div className="grid w-full grid-cols-2 border-t border-line pt-3">
              <div>
                <div className="label text-[10px]">Setpoint</div>
                <div className="font-mono text-lg tabular-nums">{n(tel?.setpoint_c, 1)} °C</div>
              </div>
              <div className="border-l border-line">
                <div className="label text-[10px]">{steam ? "Brew probe" : "Steam probe"}</div>
                <div className="font-mono text-lg tabular-nums text-dim">
                  {n(steam ? tel?.brew_c : tel?.steam_c, 1)} °C
                </div>
              </div>
            </div>
          </Card>
          {/* Only while steaming, and only when the feature is on: a session
              budget of 0 s used means it has not been enabled. The pump reads
              3 % on the bar below during a dose, which is easy to miss. */}
          {steam && (cfg?.steam_fill_pct ?? 0) > 0 ? (
            <Card className="order-3 md:order-none">
              <div className="flex items-center justify-between">
                <h2 className="label">Water fill</h2>
                {tel?.steam_fill ? <Chip tone="hot">filling</Chip> : <Chip tone="dim">idle</Chip>}
              </div>
              <Bar
                label="Session budget"
                value={`${n(tel?.steam_fill_s, 0)} of ${n(cfg?.steam_fill_max_s, 0)} s used`}
                pct={((tel?.steam_fill_s ?? 0) / Math.max(1, cfg?.steam_fill_max_s ?? 1)) * 100}
                fill="bg-hot"
              />
            </Card>
          ) : null}
          <Card className="order-4 md:order-none">
            <Bar
              label="Heater"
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
              label="Pump"
              value={`${tel?.pump_applied_pct ?? 0}%`}
              pct={tel?.pump_applied_pct ?? 0}
              fill="bg-accent"
            />
            {/* null means the transducer is not reporting. Show that as "—"
                over a hatched track rather than 0 bar: a machine at rest also
                reads 0, and the two must not look the same. It is a state, not
                an error, so no banner — the machine is still perfectly usable
                open-loop. Hot above the taper threshold, where the machine
                stops doing what it was asked and starts protecting itself. */}
            <Bar
              label={
                target > 0 ? (
                  <>
                    Pressure <span className="font-mono text-faint">→ {n(target, 1)}</span>
                  </>
                ) : (
                  "Pressure"
                )
              }
              value={bar === null ? (tel ? "— sensor silent" : "—") : `${n(bar, 1)} bar`}
              /* Silent only when telemetry IS arriving without a pressure:
               * before the first frame nothing is known, and blaming the
               * transducer for a socket that has not opened would be a lie. */
              silent={tel !== null && bar === null}
              pct={bar === null ? 0 : (bar / PRESSURE_FULL_SCALE_BAR) * 100}
              target={target > 0 ? (target / PRESSURE_FULL_SCALE_BAR) * 100 : undefined}
              fill={bar !== null && bar > PRESSURE_WARN_BAR ? "bg-hot" : "bg-accent"}
            />
          </Card>
          <Card className="order-5 md:order-none">
            <div className="flex items-center justify-between gap-3">
              <h2 className="label">Scale</h2>
              {/* Shrinks and right-aligns so a long phase name wraps under itself
                  rather than pushing the weight off on a narrow phone. */}
              {PHASE_TEXT[phase] ? <Chip>{PHASE_TEXT[phase]}</Chip> : null}
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-mono text-[44px] font-light leading-none tracking-[-0.03em] tabular-nums">
                {n(tel?.weight_g, 2)}
                <span className="ml-1 text-lg tracking-normal text-dim">g</span>
              </span>
              {active ? (
                <span className="font-mono text-lg tabular-nums text-dim">/ {n(shot?.target, 1)} g</span>
              ) : null}
            </div>

            {active ? (
              <>
                <div className="h-2.5 rounded-full bg-sunken">
                  <div
                    className="h-2.5 rounded-full bg-accent transition-[width] duration-100"
                    style={{
                      width: `${Math.max(0, Math.min(100, ((shot?.delivered_g ?? 0) / Math.max(0.1, shot?.target ?? 1)) * 100))}%`,
                    }}
                  />
                </div>
                <span className="font-mono text-[13px] tabular-nums text-dim">
                  {n(shot?.delivered_g, 2)} g delivered · {n(tel?.flow_gs, 1)} g/s
                </span>
              </>
            ) : null}

            {/* The split, straight from telemetry. No setInterval and no
                Date.now() behind a single rendered number — the one Date in this
                client names a downloaded file and is read by nothing, see
                shotCsv.ts. The firmware owns the clock, it publishes at 10 Hz,
                and it FREEZES these three at the ending, so the finished shot's
                times stay on screen instead of blanking to 0:00 at the one moment
                they are worth reading. */}
            <div className="flex border-t border-line pt-3">
              <Clock
                label="Pre-infusion"
                ms={shot?.preinfusion_ms}
                live={phase === "preinfusion" || phase === "soak"}
              />
              <Clock label="Extraction" ms={shot?.extraction_ms} live={phase === "extracting"} />
              <Clock label="Total" ms={shot?.elapsed_ms} live={false} />
            </div>

            {active && shot?.disturbed ? (
              <div className="flex items-center gap-2.5 rounded-xl bg-warn/10 px-3.5 py-2.5 text-[13px] text-warn-ink">
                <I.Warning />
                Scale disturbed — the yield is read at the cut
              </div>
            ) : null}
            {!active ? (
              <span className="font-mono text-[13px] tabular-nums text-dim">
                Last shot: {shot?.last_end ?? "none"}
                {shot && shot.last_end !== "none" ? ` · ${n(shot.net_g, 1)} g in the cup` : ""}
              </span>
            ) : null}
          </Card>
          </div>
          <div className="contents md:flex md:w-[360px] md:shrink-0 md:flex-col md:gap-4">
          <div className="order-2 md:order-none">
            <RecipeSelector />
          </div>
          {/* The graph is NOT on this screen, only behind this button — on every
              width, the laptop included. Two passes went into making an inline
              card readable on a phone and the honest answer was that nobody read
              it there — the overlay is where a shot gets looked at, sideways,
              which is why that is where the legend, the aspect cap and the
              START/STOP control all ended up. See app/AGENTS.md before putting a
              chart back on Live, however much room a wide screen seems to have.

              Nothing is lost by not drawing: the recorder in store/chart.ts
              subscribes at module scope, so it runs whether or not a chart is
              mounted. Open this ten seconds into an extraction and the curve is
              there from t = 0. */}
          {graphOn ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className={cx(
                "flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl border border-line-strong bg-card text-[15px] font-medium text-text hover:border-dim",
                "order-6 md:order-none",
              )}
            >
              <I.Profile size={18} />
              Shot graph
            </button>
          ) : null}
          <div className="order-7 md:order-none">
            <Segmented
              big
              label="Mode"
              value={(SELECTABLE_MODES as readonly string[]).includes(mode) ? (mode as SelectableMode) : null}
              options={SELECTABLE_MODES.map((m: SelectableMode) => ({
                value: m,
                label: m,
                hot: m === "steam",
              }))}
              onChange={(m) => setMode(m)}
              disabled={busy}
            />
          </div>
          {mode === "cooldown" ? (
            <Card className="order-8 md:order-none">
              <p className="text-sm">
                Cooling the boiler back to brew temperature. The pump is running and the heater is
                off.
              </p>
            </Card>
          ) : null}
          {tooHotToBrew && !active && mode !== "cooldown" ? (
            <div className="order-9 flex flex-col gap-2 md:order-none">
              <Button label="Cool down for brewing" tone="plain" onClick={() => void cooldown()} />
              <Hint>
                The boiler is well above brew temperature. Cooling runs the pump with the heater
                off until it is back at the setpoint, then switches to brew if you were brewing or steaming.
              </Hint>
            </div>
          ) : null}
          </div>
        </div>
      </Body>

      {/* START / STOP, pinned below the scrolling column so it is in the same
          place whatever the screen above it holds — never scrolled away, never
          moved by a card appearing. Disabled, it keeps its size and says why
          inside itself rather than vanishing. */}
      <Pinned>
        <Button
          big
          label={active ? "STOP" : "START SHOT"}
          tone={active ? "danger" : "go"}
          disabled={!active && mode !== "brew"}
          reason="switch to brew"
          onClick={() => void (active ? stopShot() : startShot())}
        />
      </Pinned>

      {graphOn && expanded ? <ShotChartOverlay onClose={() => setExpanded(false)} /> : null}
    </Screen>
  );
}

/** The bottom slot the shot control lives in. On a wide screen it sits under
 *  the right-hand column, where the hand already is after setting the mode. */
function Pinned({ children }: { children: React.ReactNode }) {
  return (
    <div className="shrink-0 border-t border-line bg-bg/90 px-4 py-3 backdrop-blur">
      <div className="mx-auto flex max-w-lg md:max-w-5xl md:justify-end">
        <div className="w-full md:w-[360px]">{children}</div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between py-2.5">
      <dt className="text-sm text-dim">{label}</dt>
      <dd className="font-mono text-[15px] tabular-nums">{value}</dd>
    </div>
  );
}
