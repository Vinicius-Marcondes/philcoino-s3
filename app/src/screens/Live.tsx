import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  SELECTABLE_MODES,
  type Config,
  type SelectableMode,
  type ShotEnd,
  type ShotPhase,
  type Telemetry,
} from "../api/types";
import {
  Bar,
  Body,
  Button,
  Card,
  Chip,
  DepthToggle,
  ErrorBanner,
  Header,
  Hint,
  Screen,
  Segmented,
  StatusLine,
} from "../components/Common";
import { Dial, HeroFigure } from "../components/Dial";
import * as I from "../components/Icons";
import { RecipeSelector } from "../components/RecipeSelector";
import { ShotChart } from "../components/ShotChart";
import { cx } from "../cx";
import { formatClock, formatDecimal, formatDuration } from "../format";
import { linked } from "../api/journal";
import { downloadShotCsv, type Taste } from "../shotCsv";
import { hasCompletedShot, subscribeChart, useChartPrefs } from "../store/chart";
import { useDepth, type Depth } from "../depth";
import { useMachine, type Connection } from "../store/machine";
import { useRecipes } from "../store/recipes";
import { useUpload } from "../store/upload";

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

/** The mode control's words, by depth. The VALUES posted are the API's and
 *  never change; only what a person reads does. Someone who has never heard of
 *  a brew mode knows what Coffee and Steam milk are, and Rest says the machine
 *  is not heating without making it sound broken. */
const MODE_LABEL: Record<Depth, Record<SelectableMode, string>> = {
  simple: { idle: "Rest", brew: "Coffee", steam: "Steam milk" },
  barista: { idle: "Idle", brew: "Brew", steam: "Steam" },
};

interface Status {
  line: string;
  sub?: string;
  tone?: "hot";
}

/** The sentence at the top of Live: what the machine is doing, then what to do.
 *
 * Pure, over the same telemetry the rest of the screen reads, so it can never
 * disagree with the dial under it. No time estimates: every clock on this panel
 * comes from telemetry (docs/04-app.md), and a "ready in 2 minutes" guessed from
 * a heating rate would be the first number on the screen that was invented.
 * The dial shows how far there is to go instead. */
function statusFor(
  tel: Telemetry | null,
  cfg: Config | null,
  connection: Connection,
  recipe: { name: string; target_g: number } | undefined,
): Status {
  if (connection !== "open" || tel === null) {
    return connection === "connecting"
      ? { line: "Looking for the machine…" }
      : { line: "Can't reach the machine.", sub: "Is it switched on, and on the same Wi-Fi as this phone?" };
  }
  const shot = tel.shot;
  const dec = (v: number | undefined, dp = 0) => formatDecimal(v, dp);
  if (shot?.active) {
    const phase = shot.phase ?? "extracting";
    if (phase === "preinfusion") return { line: "Wetting the coffee…", sub: "Gently, before the real pressure." };
    if (phase === "soak") return { line: "Soaking the coffee…", sub: "The pump pauses here on purpose." };
    return {
      line: `Pulling your shot · ${dec(shot.delivered_g)} g so far`,
      sub: `It stops on its own at ${dec(shot.target)} g.`,
    };
  }
  switch (tel.mode) {
    case "cooldown":
      return { line: "Cooling back down for coffee.", sub: "The pump runs with the heater off, then it switches back on its own." };
    case "manual":
      return { line: "In manual control.", sub: "The usual controls are paused." };
    case "steam":
      return tel.steam_c >= tel.setpoint_c - 3
        ? { line: "Ready to steam.", sub: "Open the steam knob. Switch back to Coffee when you're done.", tone: "hot" }
        : { line: "Heating for milk.", sub: "Purge the wand first, then wait for the dial.", tone: "hot" };
    case "brew": {
      const set = tel.setpoint_c || cfg?.brew_setpoint_c || 93;
      if (tel.brew_c > set + 10) return { line: "Too hot for coffee right now.", sub: "Cool it down below, or give it a few minutes." };
      if (tel.brew_c < set - 2) return { line: "Warming up.", sub: `${dec(tel.brew_c)} of ${dec(set)} °C. Grind and put a cup on while you wait.` };
      return {
        line: "Ready for coffee.",
        sub: recipe ? `${recipe.name} · ${recipe.target_g} g. Put a cup on and press start.` : "Put a cup on and press start.",
      };
    }
    default:
      return { line: "Resting.", sub: "Choose Coffee to start warming up." };
  }
}

/** How the last shot ended, in words, for the result card. Only the endings a
 *  person did not ask for need explaining. */
const END_TEXT: Partial<Record<ShotEnd, string>> = {
  sensor_lost: "the pressure sensor stopped reporting",
  timeout: "it ran past the time limit",
  scale_stalled: "the scale stopped changing",
  no_progress: "no coffee was coming through",
  fault: "the machine latched a fault",
};

/** The three answers, in the order a tongue meets them, with the one thing to
 *  do about each. The hint is the whole point of asking: it turns a word
 *  anyone can say into the adjustment an expert would make. */
const TASTES: { value: Taste; label: string; hint: string }[] = [
  { value: "sour", label: "Sour", hint: "Next time, grind a little finer." },
  { value: "right", label: "Just right", hint: "Keep the grind where it is." },
  { value: "bitter", label: "Bitter", hint: "Next time, grind a little coarser." },
];

/** The card that appears when a shot ends: the result in one sentence, and —
 *  when the journal is linked — one tap to keep it with how it tasted.
 *
 * delivered_g, not net_g. The firmware freezes delivered_g at the ending, while
 * net_g is what the scale says NOW and goes negative the moment the cup is
 * lifted — the same trap the CSV export's latch exists for (app/AGENTS.md).
 * Dismissed in local state and re-armed by the next shot's start edge, so it
 * never outlives the page: nothing about a shot is kept on the machine (the
 * "no shot history" non-goal). Saving SENDS the shot to the journal, which is
 * where shots are kept; store/upload.ts holds that state, shared with the
 * overlay's Upload button so the shot is never sent twice. */
function ShotResult({ barista }: { barista: boolean }) {
  const active = useMachine((s) => s.telemetry?.shot?.active ?? false);
  const end = useMachine((s) => s.telemetry?.shot?.last_end ?? "none");
  const delivered = useMachine((s) => s.telemetry?.shot?.delivered_g);
  const net = useMachine((s) => s.telemetry?.shot?.net_g);
  const elapsed = useMachine((s) => s.telemetry?.shot?.elapsed_ms);
  const link = useRecipes((s) => s.link);
  /* A recording exists only for a shot whose start edge this page saw, with
   * the graph on or the journal linked (store/chart.ts). */
  const recorded = useSyncExternalStore(subscribeChart, hasCompletedShot);
  const upload = useUpload((s) => s.upload);
  const send = useUpload((s) => s.send);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (active) setDismissed(false);
  }, [active]);
  if (active || end === "none" || dismissed) return null;

  const g = formatDecimal(delivered, 1);
  /* Whole seconds, truncated the way formatClock() truncates, so the sentence
   * never says 36 s beside a clock that reads 0:35. */
  const s = String(Math.floor((elapsed ?? 0) / 1000));
  const why = END_TEXT[end];
  const canSave = linked(link) && recorded;
  const chosen = TASTES.find((t) => t.value === upload?.taste);
  const sent = upload?.state === "done" || upload?.state === "dupe";

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4 shadow-pop">
      <div className="flex items-center justify-between gap-3">
        <span className="label">Shot done</span>
        <button type="button" onClick={() => setDismissed(true)} className="text-[13px] font-medium text-dim hover:text-text">
          Dismiss
        </button>
      </div>
      <p className="text-[22px] font-semibold leading-7 tracking-[-0.01em]">
        {end === "target" || end === "recipe_complete" ? "Nice: " : end === "stopped" ? "Stopped at " : "Ended early at "}
        <span className="font-mono font-medium">{g}</span> g in <span className="font-mono font-medium">{s}</span> s.
      </p>
      {why ? <p className="text-[14px] text-dim">It stopped because {why}.</p> : null}
      {barista ? (
        <p className="font-mono text-[13px] tabular-nums text-dim">
          ended: {end} · scale now {formatDecimal(net, 1)} g
        </p>
      ) : null}

      {canSave && !sent ? (
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <span className="text-[14px] text-dim">How did it taste?</span>
          <div role="group" aria-label="Taste" className="grid grid-cols-3 gap-2">
            {TASTES.map((t) => (
              <button
                key={t.value}
                type="button"
                disabled={upload?.state === "busy"}
                aria-pressed={upload?.taste === t.value}
                onClick={() => send(t.value)}
                className={cx(
                  "h-12 rounded-sm border text-[15px] font-medium transition-colors enabled:active:translate-y-px disabled:opacity-60",
                  upload?.taste === t.value
                    ? "border-accent bg-accent text-accent-ink shadow-key"
                    : "border-line-strong bg-card text-text hover:bg-surface-2",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={upload?.state === "busy"}
              onClick={() => send()}
              className="text-[13px] font-medium text-dim hover:text-text disabled:opacity-60"
            >
              Save without rating
            </button>
            {upload?.state === "busy" ? <span className="text-[13px] text-dim">Saving…</span> : null}
          </div>
          {upload?.state === "error" ? (
            /* A phone has no hover, so the reason cannot live only in a tooltip. */
            <p role="alert" className="text-[13px] text-hot-ink">
              Couldn't save: {upload.text}. Tap again to retry.
            </p>
          ) : null}
        </div>
      ) : null}

      {sent ? (
        <div className="flex flex-col gap-1 border-t border-line pt-3">
          <p className="text-[14px] font-medium text-ok-ink">
            {upload?.state === "dupe" ? "Already in your journal" : "Saved to your journal"}
            {chosen ? ` · tasted ${chosen.label.toLowerCase()}` : ""}.
          </p>
          {chosen ? <p className="text-[14px] text-dim">{chosen.hint}</p> : null}
        </div>
      ) : null}

      {!linked(link) && barista ? (
        <p className="text-[13px] text-dim">Link the journal in Settings to keep shots and how they tasted.</p>
      ) : null}
    </section>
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
  /* Shared with Live's result card (store/upload.ts), so whichever sends the
   * shot first wins and the other reports it — never two copies. */
  const upload = useUpload((x) => x.upload);
  const send = useUpload((x) => x.send);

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
        "shrink-0 rounded-md text-center font-semibold tracking-[0.04em] shadow-key",
        "transition-[opacity,translate] enabled:active:translate-y-px disabled:opacity-35",
        active ? "bg-stop text-stop-ink ring-4 ring-bad-soft" : "bg-go text-go-ink",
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
      className="shrink-0 rounded-sm border border-line-strong bg-card px-3 py-1.5 text-[13px] font-medium text-text"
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
      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line-strong bg-card px-3 py-1.5 text-[13px] font-medium text-text"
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
      onClick={() => send()}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-sm border bg-card px-3 py-1.5 text-[13px] font-medium disabled:opacity-60",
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
  const connection = useMachine((x) => x.connection);
  const depth = useDepth((s) => s.depth);
  const recipe = useRecipes((s) => s.recipes.find((r) => r.id === s.selected));
  const [expanded, setExpanded] = useState(false);

  const n = (v: number | undefined | null, dp = 1) => formatDecimal(v, dp);

  const shot = tel?.shot;
  /* Older firmware sends no `phase`. Falling back to "idle" keeps the timer
   * rendering rather than throwing on a missing field — `./pc dev` runs the new
   * UI against whatever is currently flashed. */
  const phase: ShotPhase = shot?.phase ?? "idle";

  /* A latched fault replaces the whole screen. No partial UI, and no ambiguity
   * about whether the machine is live. It reads the same at both depths: the
   * machine says, in the first person, that it is safe before anything else,
   * then what happened, then the code for whoever is debugging it. */
  if (tel?.fault) {
    return (
      <Screen>
        <Header right={<Chip tone="bad" solid>Fault</Chip>} />
        <div className="h-1 shrink-0 bg-bad" />
        <Body>
          <div className="flex flex-col gap-3 rounded-lg bg-bad-soft p-5">
            <span className="flex size-11 items-center justify-center rounded-full bg-bad text-stop-ink">
              <I.Warning size={22} />
            </span>
            <p className="text-[24px] font-semibold leading-tight tracking-[-0.015em] text-bad-ink">
              I switched the heater and pump off.
            </p>
            <p className="text-[16px] leading-6">{faultText(tel.fault, cfg?.steam_timeout_s)}</p>
            <span className="font-mono text-[12px] uppercase tracking-[0.06em] text-bad-ink">fault · {tel.fault}</span>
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
            If the cause is still present it will latch again immediately, which means the fault is real rather than
            stale.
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
  const barista = depth === "barista";
  const said = statusFor(tel, cfg, connection, recipe);

  /* What the header says the machine is doing. Running a shot is the loud one,
   * solid accent, because it is the state in which a glance matters most. At
   * Simple depth the sentence below says all of this, so the chip is left out
   * and the header holds only the lamp and the depth switch. */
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

  /* The one shot control, rendered in whichever slot the layout shows (see
   * the md block in the right column and the phone's Pinned bar). */
  const shotControl = (
    <Button
      big
      label={active ? "STOP" : "START SHOT"}
      tone={active ? "danger" : "go"}
      disabled={!active && mode !== "brew"}
      reason={barista ? "switch to brew" : "choose Coffee first"}
      onClick={() => void (active ? stopShot() : startShot())}
    />
  );

  const temp = steam ? tel?.steam_c : tel?.brew_c;
  const setpoint = tel?.setpoint_c ?? (steam ? cfg?.steam_setpoint_c : cfg?.brew_setpoint_c);

  return (
    <Screen>
      <Header right={barista ? <span className="hidden sm:contents">{status}</span> : undefined} trailing={<DepthToggle />} />
      <ErrorBanner />
      <Body wide>
        {/* Two columns from md up: what the machine is doing on the left, the
            things you set and press on the right, under which the pinned
            control sits. Each column stacks on its own, so a tall card on one
            side leaves no hole in the other. On a phone the two wrappers are
            `display: contents` and the cards fall into one column — the
            sentence, the dial, then (Barista) the live detail, then what you
            choose, nearest the thumb and the START slot — which is what the
            order-* classes spell out.

            Simple and Barista are this ONE screen with the detail cards shown
            or not (src/depth.ts). Nothing moves between them: a card that
            Barista adds only ever appears between two that Simple already had,
            so switching never shifts a control a thumb has already found. */}
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-4">
          <div className="contents md:flex md:min-w-0 md:flex-1 md:flex-col md:gap-4">
          <div className="order-1 pt-1 md:order-none">
            <StatusLine line={said.line} sub={said.sub} tone={said.tone} />
          </div>
          <Card className={cx("order-2 items-center gap-2 text-center md:order-none", steam && "border-t-[3px] border-t-hot")}>
            <span className={cx("label", steam && "text-hot-ink")}>{steam ? "Steam" : "Brew"}</span>
            {/* The dial is the plate; the number is the reading. Brew is
                scaled 20–100 °C and steam 80–150 °C, so a cold machine shows a
                short arc, never a needle parked at nothing. */}
            <Dial
              value={temp}
              min={steam ? 80 : 20}
              max={steam ? 150 : 100}
              major={steam ? 2 : 4}
              setpoint={setpoint}
              hot={steam}
              /* Pressure rides inside the temperature arc at both depths: the
                 two numbers a shot is made of, on one instrument. Not in
                 steam, where the pump line's pressure means nothing. Scaled
                 to the transducer's full scale, the same as the Barista bar,
                 so the two never disagree about how far along it is. */
              inner={steam ? undefined : { value: bar, max: PRESSURE_FULL_SCALE_BAR, target: target > 0 ? target : null }}
              label={`${steam ? "Steam" : "Brew"} temperature ${n(temp, 1)} °C, setpoint ${n(setpoint, 0)} °C${steam ? "" : `, pressure ${bar === null ? "unknown" : `${n(bar, 1)} bar`}`}`}
            >
              <HeroFigure value={n(temp, 1)} unit="°C" hot={steam} />
            </Dial>
            {!steam ? (
              <span className="flex items-baseline gap-2" aria-hidden="true">
                <span className="label">Pressure</span>
                <span className="font-mono text-[15px] tabular-nums">
                  {bar === null ? "—" : n(bar, 1)}
                  <span className="ml-1 text-[12px] text-dim">bar</span>
                  {target > 0 ? <span className="ml-1.5 text-[12px] text-faint">→ {n(target, 1)}</span> : null}
                </span>
              </span>
            ) : null}
            {barista ? (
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
            ) : null}
          </Card>
          {/* Only while steaming, and only when the feature is on: a session
              budget of 0 s used means it has not been enabled. The pump reads
              3 % on the bar below during a dose, which is easy to miss. */}
          {barista && steam && (cfg?.steam_fill_pct ?? 0) > 0 ? (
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
          {barista ? (
          <Card className="order-4 gap-4 md:order-none">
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
          ) : null}
          {barista ? (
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
                <span className="ml-1 font-sans text-lg tracking-normal text-dim">g</span>
              </span>
              {active ? (
                <span className="font-mono text-lg tabular-nums text-dim">/ {n(shot?.target, 1)} g</span>
              ) : null}
            </div>

            {active ? (
              <>
                <div className="h-2.5 rounded-full bg-sunken shadow-well">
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
            <div className="flex gap-2 rounded-md bg-sunken px-3.5 py-3 shadow-well">
              <Clock
                label="Pre-infusion"
                ms={shot?.preinfusion_ms}
                live={phase === "preinfusion" || phase === "soak"}
              />
              <Clock label="Extraction" ms={shot?.extraction_ms} live={phase === "extracting"} />
              <Clock label="Total" ms={shot?.elapsed_ms} live={false} />
            </div>

            {active && shot?.disturbed ? (
              <div className="flex items-center gap-2.5 rounded-sm bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn-ink">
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
          ) : null}
          {/* Simple keeps one warning from the scale card, because it is about
              the cup and not about the machine's internals. */}
          {!barista && active && shot?.disturbed ? (
            <div className="order-5 flex items-center gap-2.5 rounded-sm bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn-ink md:order-none">
              <I.Warning />
              Something knocked the scale — the yield is read at the cut.
            </div>
          ) : null}
          </div>
          {/* Sticky from md up, so the controls — and the START/STOP slot at
              their foot — stay in view while the readouts on the left scroll. */}
          <div className="contents md:sticky md:top-0 md:flex md:w-[360px] md:shrink-0 md:flex-col md:gap-4 md:self-start">
          <div className="order-6 md:order-none">
            <ShotResult barista={barista} />
          </div>
          <div className="order-7 md:order-none">
            <RecipeSelector />
          </div>
          {/* The graph is NOT on this screen, only behind this button — on every
              width, the laptop included. Two passes went into making an inline
              card readable on a phone and the honest answer was that nobody read
              it there — the overlay is where a shot gets looked at, sideways,
              which is why that is where the legend, the aspect cap and the
              START/STOP control all ended up. See app/AGENTS.md before putting a
              chart back on Live, however much room a wide screen seems to have.

              Barista only: it is the deepest view this panel has.

              Nothing is lost by not drawing: the recorder in store/chart.ts
              subscribes at module scope, so it runs whether or not a chart is
              mounted. Open this ten seconds into an extraction and the curve is
              there from t = 0. */}
          {graphOn && barista ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className={cx(
                "flex h-12 shrink-0 items-center justify-center gap-2 rounded-sm border border-line-strong bg-card text-[15px] font-medium text-text hover:bg-surface-2",
                "order-8 md:order-none",
              )}
            >
              <I.Profile size={18} />
              Shot graph
            </button>
          ) : null}
          <div className="order-9 md:order-none">
            <Segmented
              big
              label="Mode"
              value={(SELECTABLE_MODES as readonly string[]).includes(mode) ? (mode as SelectableMode) : null}
              options={SELECTABLE_MODES.map((m: SelectableMode) => ({
                value: m,
                label: MODE_LABEL[depth][m],
                hot: m === "steam",
              }))}
              onChange={(m) => setMode(m)}
              disabled={busy}
            />
          </div>
          {/* From md up, the shot slot lives HERE, under the mode it depends
              on, in the sticky column — and the bottom bar is gone. Same one
              control as the phone's pinned slot below (shotControl), same size
              and the same disabled-with-a-reason shape; only its place moves
              with the layout, never with the machine's state. */}
          <div className="hidden md:block">{shotControl}</div>
          {mode === "cooldown" ? (
            <Card className="order-10 md:order-none">
              <p className="text-sm">
                Cooling the boiler back to brew temperature. The pump is running and the heater is
                off.
              </p>
            </Card>
          ) : null}
          {tooHotToBrew && !active && mode !== "cooldown" ? (
            <div className="order-11 flex flex-col gap-2 md:order-none">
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

      {/* START / STOP on a phone: pinned below the scrolling column so it is in
          the same place whatever the screen above it holds — never scrolled
          away, never moved by a card appearing, and identical at both depths.
          From md up it moves under the mode control in the sticky right column
          instead (above), because a full-width bar under two columns read as
          detached from everything it acts on. Disabled, it keeps its size and
          says why inside itself rather than vanishing, in the words the mode
          control is using. */}
      <Pinned phoneOnly>{shotControl}</Pinned>

      {graphOn && expanded ? <ShotChartOverlay onClose={() => setExpanded(false)} /> : null}
    </Screen>
  );
}

/** The bottom slot the shot control lives in. `phoneOnly` hides it from md up,
 *  where Live puts the control under the mode instead; the fault screen keeps
 *  it at every width, since Clear fault has no column to live in. */
function Pinned({ children, phoneOnly }: { children: React.ReactNode; phoneOnly?: boolean }) {
  return (
    <div className={cx("shrink-0 border-t border-line bg-bg/90 px-4 py-3 backdrop-blur", phoneOnly === true && "md:hidden")}>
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
