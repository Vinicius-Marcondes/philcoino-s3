import { memo, useEffect, useRef, useState, type ReactNode } from "react";

import type { Config, PumpCalResult } from "../api/types";
import { Body, Button, Card, ErrorBanner, Header, Hint, Screen, Segmented } from "../components/Common";
import * as I from "../components/Icons";
import { cx } from "../cx";
import { useDepth, type Depth } from "../depth";
import { formatDecimal, parseDecimal } from "../format";
import { SERIES, useChartPrefs } from "../store/chart";
import { useRecipes } from "../store/recipes";
import { DEFAULT_HOST, useMachine } from "../store/machine";
import { useTheme, type ThemePref } from "../theme";
import { APP_VERSION } from "../version";

type Key = keyof Config;

/* One committer per key, created once and reused forever.
 *
 * Field is memoised (see below) and a prop that is a fresh closure on every
 * render would defeat that completely — which is the whole point of the
 * memo, so the two have to be read together. patchConfig is read off the
 * store rather than through the hook because an action's identity is stable
 * and this is not inside a component. */
const committers = new Map<Key, (v: number) => void>();
const commit = (k: Key) => {
  let fn = committers.get(k);
  if (!fn) {
    fn = (v: number) => void useMachine.getState().patchConfig({ [k]: v } as Partial<Config>);
    committers.set(k, fn);
  }
  return fn;
};

/* The open calibration window, subscribing to telemetry ITSELF — the same
 * reason LiveWeight does in screens/Scale.tsx.
 *
 * Scalars, one subscription each, never the `pump_cal` object: that is a fresh
 * object on every frame, so selecting it whole would re-render this ten times a
 * second whether or not a stroke had landed. */
const CalWindow = memo(function CalWindow() {
  const seconds = useMachine((x) => x.telemetry?.pump_cal?.seconds ?? 0);
  const strokes = useMachine((x) => x.telemetry?.pump_cal?.strokes ?? 0);
  const ml = useMachine((x) => x.telemetry?.pump_cal?.ml_modelled ?? 0);
  const grams = useMachine((x) => x.telemetry?.pump_cal?.g_measured ?? 0);
  const bar = useMachine((x) => x.telemetry?.pump_cal?.mean_bar ?? 0);
  return (
    <p className="font-mono text-xs/[18px] tabular-nums text-dim">
      {formatDecimal(seconds, 1)} s · {strokes} strokes · {formatDecimal(ml, 2)} ml modelled ·{" "}
      {formatDecimal(grams, 2)} g measured · {formatDecimal(bar, 2)} bar
    </p>
  );
});

/* There is no "signed decimal" inputMode, and the tidy numeric keypads do not
 * carry a minus key — so a field whose firmware bound is genuinely negative,
 * meaning the sensor offsets, has to give up the keypad for the full keyboard.
 * Harmless on a laptop and necessary on a phone browser. Junk typed on it
 * parses to NaN and the field reverts on blur, exactly as it always has. */
const inputModeFor = (signed: boolean) => (signed ? "text" : "decimal");

/** Writes on blur, not on keystroke: every PATCH commits to NVS, which disables
 *  the flash cache for tens of milliseconds. Debouncing a slider would still be
 *  dozens of writes; blur is one.
 *
 *  MEMOISED, and it has to be. Telemetry arrives at 10 Hz and this screen
 *  subscribes to it for the live millivolt readout, so the screen re-renders
 *  every 100 ms. A controlled input re-rendered that often has its caret yanked
 *  back before the user can place it — you could not tap the end of a number to
 *  edit it, only select-all and retype. Every prop below is a literal or a
 *  stable committer, so the memo actually holds. */
const Field = memo(function Field({
  label,
  hint,
  value,
  onCommit,
  editable = true,
  suffix,
  signed = false,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  onCommit: (v: number) => void;
  editable?: boolean;
  suffix?: string;
  /* Opt-in: only for the fields the firmware actually clamps below zero. */
  signed?: boolean;
}) {
  const formattedValue = value === undefined ? "" : formatDecimal(value);
  const [text, setText] = useState(formattedValue);

  /* Never overwrite what someone is in the middle of typing. A ref, not state,
   * and deliberately NOT in the dependency list: making it a dependency would
   * fire this on blur and snap the field back to the old number for the length
   * of the PATCH round-trip. The effect should run when the MACHINE's value
   * changes and at no other time. */
  const focused = useRef(false);

  /* Follow the machine when it disagrees — values are CLAMPED rather than
   * rejected, so what comes back may differ from what was typed, and the field
   * must show what was actually stored. */
  useEffect(() => {
    if (!focused.current) setText(formattedValue);
  }, [formattedValue]);

  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <label className={cx("block text-[15px]", !editable && "text-dim")}>{label}</label>
        {hint ? <span className="mt-0.5 block text-xs/[18px] text-dim">{hint}</span> : null}
      </div>
      <input
        value={text}
        disabled={!editable}
        onChange={(e) => setText(e.target.value)}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          const v = parseDecimal(text);
          if (Number.isFinite(v) && v !== value) onCommit(v);
          else setText(formattedValue);
        }}
        inputMode={inputModeFor(signed)}
        aria-label={label}
        className={cx(
          "h-10 w-[92px] shrink-0 rounded-sm border px-2.5 text-right font-mono text-[15px] tabular-nums outline-none focus:border-accent",
          editable ? "border-line-strong bg-card text-text shadow-well" : "border-dashed border-line bg-transparent text-faint",
        )}
      />
      {suffix ? (
        <span className="w-[42px] shrink-0 font-mono text-xs text-faint">{suffix}</span>
      ) : null}
    </div>
  );
});

/** A labelled switch. Used where a setting is genuinely on/off rather than a
 *  number, so the user is not expected to know that some magic value disables
 *  a feature.
 *
 *  A button with role="switch" rather than a checkbox: it needs no hidden input
 *  to style around, and it announces itself correctly to a screen reader. */
function Toggle({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  /* Greyed AND inert, together. A switch that ignores taps while still looking
   * live reads as a broken control rather than a locked one — and the one place
   * this is used, the lock lasts a whole extraction. */
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <span className={cx("block text-[15px]", disabled && "text-dim")}>{label}</span>
        {hint ? <span className="mt-0.5 block text-xs/[18px] text-dim">{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!value)}
        className={cx(
          "relative h-7 w-12 shrink-0 rounded-full transition-colors",
          value ? "bg-accent" : "bg-line-strong",
          disabled && "opacity-35",
        )}
      >
        <span
          className={cx(
            "absolute top-1 size-5 rounded-full bg-white shadow transition-[left]",
            value ? "left-6" : "left-1",
          )}
        />
      </button>
    </div>
  );
}

/* A small segmented picker, for the one setting that is a choice rather than a
 * number or a switch.
 *
 * Deliberately does NOT offer "instant" (curve 4), even though the firmware
 * accepts it: a ramp duration of 0 already means step, so putting a second way
 * to say the same thing on screen is two controls that can disagree. */
function Choice({
  label,
  hint,
  value,
  options,
  onChange,
  editable = true,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  options: { value: number; label: string }[];
  onChange: (v: number) => void;
  editable?: boolean;
}) {
  return (
    <div>
      <span className={cx("block text-[15px]", !editable && "text-dim")}>{label}</span>
      {hint ? <span className="mt-0.5 block text-xs/[18px] text-dim">{hint}</span> : null}
      <div className="mt-2">
        <Segmented
          label={label}
          value={value === undefined ? null : String(value)}
          options={options.map((o) => ({ value: String(o.value), label: o.label }))}
          onChange={(v) => onChange(Number(v))}
          disabled={!editable}
        />
      </div>
    </div>
  );
}

/* Gaggiuino's TransitionCurve numbering — see pressure_ramp.h. */
const RAMP_CURVES = [
  { value: 3, label: "Linear" },
  { value: 1, label: "Ease in" },
  { value: 2, label: "Ease out" },
  { value: 0, label: "S-curve" },
];

/** One row of the About card: a label and a figure that may not be known yet. */
const Row = ({ label, value }: { label: string; value: string | null }) => (
  <div className="flex items-baseline gap-3 py-2.5">
    <dt className="min-w-0 flex-1 text-sm text-dim">{label}</dt>
    <dd className="shrink-0 font-mono text-[13px] tabular-nums">{value ?? "\u2014"}</dd>
  </div>
);

/** What is actually running, on both halves.
 *
 * The two version lines are separate on purpose, because the two halves are
 * flashed separately: `./pc deploy --web-only` moves the UI and leaves the
 * firmware alone, and a browser holding a cached bundle moves NEITHER while
 * looking like it did. A UI build that disagrees with what you just deployed is
 * the silent failure this card exists to make visible.
 *
 * Everything but the first line comes from /api/ota and reads as a dash until
 * it lands — or permanently, on firmware too old to answer. See
 * docs/08-releases.md for what the parts of a version string mean; the short
 * answer is that `-dirty` was built from a tree with uncommitted changes and
 * corresponds to no commit at all.
 */
const About = memo(function About() {
  const ota = useMachine((x) => x.ota);

  return (
    <Card title="About">
      <dl className="-my-1 divide-y divide-line">
        <Row label="UI build" value={APP_VERSION} />
        <Row label="Firmware" value={ota?.version ?? null} />
        <Row label="Built" value={ota?.built ?? null} />
        <Row label="ESP-IDF" value={ota?.idf ?? null} />
        <Row label="Running slot" value={ota?.running ?? null} />
      </dl>
      <Hint>
        The UI and the firmware are flashed separately and can drift apart. If these disagree
        with what you last deployed, reload the page with the cache disabled.
      </Hint>
    </Card>
  );
});

export function Settings() {
  const cfg = useMachine((x) => x.config);
  /* Two primitive selectors rather than the whole telemetry object, which is a
   * new object 10 times a second. noSensor now only re-renders when it
   * actually flips. The millivolt readout genuinely IS live and still ticks at
   * 10 Hz — which is precisely why Field is memoised. */
  const pressureMv = useMachine((x) => x.telemetry?.pressure_mv ?? null);
  const noSensor = useMachine((x) => x.telemetry !== null && x.telemetry.pressure_bar === null);
  const patch = useMachine((x) => x.patchConfig);
  const host = useMachine((x) => x.host);
  const setHost = useMachine((x) => x.setHost);
  const refresh = useMachine((x) => x.refreshConfig);

  /* The graph switches. These write localStorage, not the machine — they are
   * display preferences and have no effect on anything the machine does, so
   * they do NOT go through `commit` or patchConfig. */
  const graphOn = useChartPrefs((x) => x.enabled);
  const graphShow = useChartPrefs((x) => x.show);
  const setGraphOn = useChartPrefs((x) => x.setEnabled);
  const setGraphShow = useChartPrefs((x) => x.setShow);
  const shotActive = useMachine((x) => x.telemetry?.shot?.active ?? false);
  /* A boolean, not the object: see CalWindow. */
  const calOpen = useMachine((x) => x.telemetry?.pump_cal != null);
  const calStart = useMachine((x) => x.pumpCalStart);
  const calStop = useMachine((x) => x.pumpCalStop);
  const [cal, setCal] = useState<PumpCalResult | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  const [calSaved, setCalSaved] = useState(false);

  const toggleCal = async () => {
    setCalBusy(true);
    try {
      if (calOpen) {
        setCal(await calStop());
      } else {
        setCal(null);
        setCalSaved(false);
        await calStart();
      }
    } finally {
      setCalBusy(false);
    }
  };

  const saveCal = async () => {
    if (cal?.suggest == null) return;
    await patch({ pump_flow_at_zero: cal.suggest });
    setCalSaved(true);
  };

  /* The firmware CLAMPS rather than rejects, so what came back is the truth.
   * A gap here is a real disagreement between this pump and the ported curve's
   * expected range, not a rounding — worth saying out loud rather than letting
   * the field quietly read a number nobody chose. */
  const calClamped =
    calSaved &&
    cal?.suggest != null &&
    cfg?.pump_flow_at_zero != null &&
    Math.abs(cfg.pump_flow_at_zero - cal.suggest) > 0.0005;

  const [hostText, setHostText] = useState(host);
  useEffect(() => setHostText(host), [host]);

  /* Preinfusion is disabled by a duration of zero — that is how the firmware
   * reads it, and shot.c falls straight through to extraction. Exposing only
   * the number would mean the user had to KNOW that 0 is the off switch, so the
   * toggle writes it for them and remembers what to restore. */
  const preinfusionOn = (cfg?.preinfusion_s ?? 0) > 0;
  const [lastPreinfusionS, setLastPreinfusionS] = useState(6);
  useEffect(() => {
    if (cfg && cfg.preinfusion_s > 0) setLastPreinfusionS(cfg.preinfusion_s);
  }, [cfg?.preinfusion_s]);

  /* Pressure control uses the same sentinel: a target of 0 bar means that
   * phase runs open-loop on its percentage instead. One toggle drives both
   * phases, because holding one phase closed-loop and the other open is a
   * combination nobody has asked for and it doubles the ways to be confused.
   *
   * Extraction is the phase that decides whether control is ON — preinfusion
   * legitimately runs at a lower target, and 3 bar is a reasonable soak. */
  const pressureOn = (cfg?.extract_bar ?? 0) > 0;
  const [lastExtractBar, setLastExtractBar] = useState(9);
  const [lastPreinfusionBar, setLastPreinfusionBar] = useState(3);
  useEffect(() => {
    if (cfg && cfg.extract_bar > 0) setLastExtractBar(cfg.extract_bar);
  }, [cfg?.extract_bar]);
  useEffect(() => {
    if (cfg && cfg.preinfusion_bar > 0) setLastPreinfusionBar(cfg.preinfusion_bar);
  }, [cfg?.preinfusion_bar]);

  /* Steam water fill, same sentinel again: a percentage of 0 is the off switch.
   * The remembered default is 3, which is Gaggiuino's raw value — and note it
   * is deliberately BELOW pump_min_pct. Under cycle-skipping a low percentage
   * is fewer full-energy strokes rather than weak ones, so it is a real
   * trickle rather than the buzz that minimum exists to avoid. */
  const fillOn = (cfg?.steam_fill_pct ?? 0) > 0;
  const [lastFillPct, setLastFillPct] = useState(3);
  useEffect(() => {
    if (cfg && cfg.steam_fill_pct > 0) setLastFillPct(cfg.steam_fill_pct);
  }, [cfg?.steam_fill_pct]);

  return (
    <Screen>
      <Header title="Settings" />
      <ErrorBanner />
      <Body>
        <Card title="Temperature">
          <Field label="Brew setpoint" value={cfg?.brew_setpoint_c} onCommit={commit("brew_setpoint_c")} suffix="°C" />
          <Field label="Steam setpoint" value={cfg?.steam_setpoint_c} onCommit={commit("steam_setpoint_c")} suffix="°C" />
          <Field
            label="Cooldown lead"
            hint="Cooling stops this far ahead of the setpoint, scaled by how fast the boiler is falling, and the probe coasts the rest. Raise it if a cooldown lands below the setpoint, lower it if it stops still hot."
            value={cfg?.cooldown_lead_s}
            onCommit={commit("cooldown_lead_s")}
            suffix="s"
          />
          <Sub title="Probe offsets">
            <Field
              label="Brew offset"
              hint="Both probes read boiler metal, not water. Subtracted from the raw reading before anything else sees it, so go NEGATIVE when the probe reads low. ±20 °C."
              value={cfg?.brew_offset_c}
              onCommit={commit("brew_offset_c")}
              suffix="°C"
              signed
            />
            <Field
              label="Steam offset"
              hint="The same, for the top probe."
              value={cfg?.steam_offset_c}
              onCommit={commit("steam_offset_c")}
              suffix="°C"
              signed
            />
          </Sub>
        </Card>

        <Card title="Shot">
          <Toggle
            label="Preinfusion"
            hint="Wets the puck at low power before extraction proper."
            value={preinfusionOn}
            onChange={(on) => void patch({ preinfusion_s: on ? lastPreinfusionS || 6 : 0 })}
          />
          <Field
            label="Preinfusion power"
            value={cfg?.preinfusion_pct}
            onCommit={commit("preinfusion_pct")}
            editable={preinfusionOn}
            suffix="%"
          />
          <Field
            label="Preinfusion time"
            value={cfg?.preinfusion_s}
            onCommit={commit("preinfusion_s")}
            editable={preinfusionOn}
            suffix="s"
          />
          <Field
            label="Soak time"
            hint="Pump off after preinfusion, letting the water spread through the puck before pressure arrives. 0 skips it. Gated on preinfusion because a soak with nothing to soak after is just a delayed start."
            value={cfg?.soak_s}
            onCommit={commit("soak_s")}
            editable={preinfusionOn}
            suffix="s"
          />
          <Field label="Extraction power" value={cfg?.extract_pct} onCommit={commit("extract_pct")} suffix="%" />
          <Field label="Default target" value={cfg?.shot_target_g} onCommit={commit("shot_target_g")} suffix="g" />
          <Field
            label="Stop lead"
            hint="Stops this far short to allow for drip after the pump cuts. ~2 g with a puck, ~4 g free-flowing."
            value={cfg?.stop_lead_g}
            onCommit={commit("stop_lead_g")}
            suffix="g"
          />
        </Card>

        <Card title="Pressure">
          <Hint>
            Holds a target pressure through the shot instead of a fixed pump percentage. With
            this off, both phases run open-loop on their percentages above.
          </Hint>
          {noSensor ? (
            <p className="text-xs/[18px] text-dim">
              No transducer reading right now — pressure control stays off until there is one.
              The machine still brews normally.
            </p>
          ) : null}
          <Toggle
            label="Pressure control"
            hint="Both phases. Off restores the fixed percentages."
            value={pressureOn}
            onChange={(on) =>
              void patch({
                extract_bar: on ? lastExtractBar || 9 : 0,
                preinfusion_bar: on ? lastPreinfusionBar || 3 : 0,
              })
            }
          />
          <Field
            label="Extraction target"
            hint="9 bar is the usual espresso figure. Capped at 10 — above that it would fight the overpressure taper."
            value={cfg?.extract_bar}
            onCommit={commit("extract_bar")}
            editable={pressureOn}
            suffix="bar"
          />
          <Sub title="Targets, ramps & flow limits">
          <Field
            label="Preinfusion target"
            hint="Lower, to wet the puck without channelling."
            value={cfg?.preinfusion_bar}
            onCommit={commit("preinfusion_bar")}
            editable={pressureOn && preinfusionOn}
            suffix="bar"
          />
          <Field
            label="Soak target"
            hint="0 means the pump is simply off through the soak, which is the usual choice. Above 0 it holds that pressure instead, keeping the puck loaded while it wets."
            value={cfg?.soak_bar}
            onCommit={commit("soak_bar")}
            editable={pressureOn && preinfusionOn}
            suffix="bar"
          />
          <Field
            label="Preinfusion ramp"
            hint="Climb to the preinfusion target over this many seconds instead of stepping to it. 0 steps, which is what the machine did before this existed. Try 5."
            value={cfg?.preinfusion_ramp_s}
            onCommit={commit("preinfusion_ramp_s")}
            editable={pressureOn && preinfusionOn}
            suffix="s"
          />
          <Field
            label="Extraction ramp"
            hint="The same, into extraction. Starts from whatever pressure is left in the group after the soak, not from zero — so this one is usually already gentle and 0 is a fine answer."
            value={cfg?.extract_ramp_s}
            onCommit={commit("extract_ramp_s")}
            editable={pressureOn}
            suffix="s"
          />
          <Choice
            label="Ramp shape"
            hint="Linear climbs at a steady rate. Ease out front-loads it — Gaggiuino's choice, but theirs ramps a short distance from an already-pressurised soak, not the whole way up from atmosphere."
            value={cfg?.ramp_curve}
            options={RAMP_CURVES}
            onChange={(v) => void patch({ ramp_curve: v })}
            editable={pressureOn && (cfg?.preinfusion_ramp_s ?? 0) + (cfg?.extract_ramp_s ?? 0) > 0}
          />
          <Field
            label="Preinfusion flow limit"
            hint="Caps how fast the pump may push during preinfusion, in ml/s. 0 is no limit — and no limit is why a shot opens at full pump. Gaggiuino uses 3."
            value={cfg?.preinfusion_flow_mls}
            onCommit={commit("preinfusion_flow_mls")}
            editable={pressureOn && preinfusionOn}
            suffix="ml/s"
          />
          <Field
            label="Extraction flow limit"
            hint="The same, during extraction. Gaggiuino uses 3 here too. If holding the target gets sloppy, put this back to 0."
            value={cfg?.extract_flow_mls}
            onCommit={commit("extract_flow_mls")}
            editable={pressureOn}
            suffix="ml/s"
          />
          <Field
            label="Soak flow limit"
            hint="Only does anything with a soak target above 0, since a soak with the pump off has nothing to limit."
            value={cfg?.soak_flow_mls}
            onCommit={commit("soak_flow_mls")}
            editable={pressureOn && preinfusionOn && (cfg?.soak_bar ?? 0) > 0}
            suffix="ml/s"
          />
          <Field
            label="Flow per stroke"
            hint="The one per-pump number in the flow model, and the whole flow trace rides on it. The default is Gaggiuino's ULKA, not a measurement of yours — measure it below rather than typing one in."
            value={cfg?.pump_flow_at_zero}
            onCommit={commit("pump_flow_at_zero")}
            suffix="ml"
          />
          </Sub>
        </Card>

        <Card title="Display">
          <Hint>This browser only — none of these is sent to the machine.</Hint>
          <ThemeChoice />
          <DepthChoice />
          <Toggle
            label="Show the graph"
            hint={
              shotActive
                ? "Locked while a shot is running. Turning it on mid-extraction would draw half a curve that looks exactly like a whole one."
                : "Recording starts when a shot starts and stops when it ends."
            }
            value={graphOn}
            disabled={shotActive}
            onChange={setGraphOn}
          />
          <Sub title="Graph series">
          <p className="text-xs/[18px] text-dim">
            Plots the extraction on the Live screen. Nothing is stored anywhere: the curve lasts
            as long as the page does, and reloading loses it. It is there to be read, to be
            screenshotted, and — once the shot has finished — to be saved as a CSV from the graph
            screen itself. That file is a copy handed to this browser, not a record the machine
            keeps.
          </p>
          {/* Unlocked during a shot, unlike the switch above, and the asymmetry
              is deliberate: every series is captured whenever the graph is on,
              so these only change what is DRAWN, never what was recorded. */}
          {SERIES.map((spec) => (
            <Toggle
              key={spec.key}
              label={`${spec.label} (${spec.unit})`}
              hint={spec.hint}
              value={graphShow[spec.key]}
              onChange={(on) => setGraphShow(spec.key, on)}
            />
          ))}
          </Sub>
        </Card>

        <h2 className="label mx-1 mt-3">Advanced &amp; calibration</h2>

        <Fold title="Steam water fill" summary={fillOn ? `on · ${formatDecimal(cfg?.steam_fill_max_s, 0)} s` : "off"}>
          <p className="text-xs/[18px] text-dim">
            While steaming, injects a trickle of water so a 100 ml boiler does not run its level
            down. It cannot raise steam pressure — cold water lowers it briefly — what it buys is
            keeping the element submerged and having water left to boil.
          </p>
          {noSensor ? (
            <p className="text-xs/[18px] text-dim">
              No transducer reading right now, so nothing will be injected. The trigger is a
              pressure reading and there is deliberately no timer fallback.
            </p>
          ) : null}
          <Toggle
            label="Water fill"
            hint="Off by default. Set the threshold below before turning it on."
            value={fillOn}
            onChange={(on) => void patch({ steam_fill_pct: on ? lastFillPct || 3 : 0 })}
          />
          <Field
            label="Fill power"
            hint="Deliberately below the pump minimum: cycle-skipping makes this fewer full strokes, not weak ones. 3 % is about 0.4 ml/s. Gaggiuino uses 3."
            value={cfg?.steam_fill_pct}
            onCommit={commit("steam_fill_pct")}
            editable={fillOn}
            suffix="%"
          />
          <Field
            label="Inject below"
            hint="MEASURE THIS. Read the pressure sealed at steam setpoint (about 1.7 bar at 130 °C), then with the steam tap open, and put this between the two. The 1.5 default leaves only 0.2 bar of margin under that — lower it if injection starts on a sealed boiler, and lower it again if you raise the steam setpoint."
            value={cfg?.steam_fill_on_bar}
            onCommit={commit("steam_fill_on_bar")}
            editable={fillOn}
            suffix="bar"
          />
          <Field
            label="Dose"
            hint="How long each injection runs. Followed by a fixed settle window, because the transducer sits between pump and boiler and reads pump discharge while the pump runs."
            value={cfg?.steam_fill_dose_s}
            onCommit={commit("steam_fill_dose_s")}
            editable={fillOn}
            suffix="s"
          />
          <Field
            label="Session budget"
            hint="Total pump-on time per steam session. There is no water level sensor on this machine — when the budget is spent, injection stops and steaming carries on without it."
            value={cfg?.steam_fill_max_s}
            onCommit={commit("steam_fill_max_s")}
            editable={fillOn}
            suffix="s"
          />
        </Fold>

        <Fold title="Flow calibration">
          <p className="text-xs/[18px] text-dim">
            Measures one window and works out the flow per stroke that would have made the model
            agree with the scale. It never runs the pump — you start the water, this only watches.
          </p>
          <p className="text-xs/[18px] text-dim">
            Jug on the drip tray, no portafilter, pump on. Nothing leaves the group until the
            shower spring cracks around 6 bar, so that is where this fits — near where a shot
            actually lives. Open the window once the flow is steady, and close it BEFORE stopping
            the pump so the water in flight cancels across both ends.
          </p>
          {calOpen ? <CalWindow /> : null}
          <Button
            label={calOpen ? "Close window and fit" : "Open window"}
            tone={calOpen ? "go" : "normal"}
            disabled={calBusy}
            onClick={() => void toggleCal()}
          />
          {cal ? (
            <>
              <p className="font-mono text-xs/[18px] tabular-nums text-dim">
                {formatDecimal(cal.seconds, 1)} s · {cal.strokes} strokes ·{" "}
                {formatDecimal(cal.ml_modelled, 2)} ml modelled against{" "}
                {formatDecimal(cal.g_measured, 2)} g measured ·{" "}
                {formatDecimal(cal.mean_bar, 2)} bar mean
              </p>
              {cal.model_changed ? (
                <p className="text-xs/[18px] text-dim">
                  Flow per stroke changed while that window was open, so those millilitres come
                  from two different models and no single figure explains them. Run it again.
                </p>
              ) : cal.suggest === null ? (
                <p className="text-xs/[18px] text-dim">
                  No strokes in that window — the pump never ran.
                </p>
              ) : (
                <>
                  <p className="font-mono text-sm/5 tabular-nums">
                    Fits {formatDecimal(cal.suggest, 4)} ml, at {formatDecimal(cal.mean_bar, 2)} bar.
                  </p>
                  {cal.g_measured <= 0 ? (
                    <p className="text-xs/[18px] text-dim">
                      The scale gained nothing over that window, so this is not a measurement of
                      anything. Check the jug is on the cell and that it was tared.
                    </p>
                  ) : null}
                  <Button
                    label={calSaved ? "Saved" : "Save as flow per stroke"}
                    disabled={calSaved}
                    onClick={() => void saveCal()}
                  />
                </>
              )}
              {calClamped ? (
                <p className="font-mono text-xs/[18px] tabular-nums text-dim">
                  Stored {formatDecimal(cfg?.pump_flow_at_zero, 4)}, not{" "}
                  {formatDecimal(cal.suggest, 4)} — the firmware clamped it to the range the
                  ported curve expects. That gap is a disagreement about this pump, not a
                  rounding, and it is worth chasing before trusting the trace.
                </p>
              ) : null}
            </>
          ) : null}
        </Fold>

        <Fold title="Pressure calibration" summary={pressureMv === null ? undefined : `${pressureMv} mV now`}>
          <p className="text-xs/[18px] text-dim">
            Neither needs a reference gauge. Set the zero from the live millivolts with the
            machine at rest, and the scale from the divider's measured resistors.
          </p>
          <p className="font-mono text-xs/[18px] tabular-nums text-dim">Reading now: {pressureMv ?? "—"} mV</p>
          <Field
            label="Zero"
            hint="Millivolts at the ADC with no pressure. Set it to the reading above."
            value={cfg?.pressure_offset_mv}
            onCommit={commit("pressure_offset_mv")}
            suffix="mV"
            signed
          />
          <Field
            label="Scale"
            hint="Millivolts per bar. 290.06 x R2/(R1+R2) for the divider you actually built."
            value={cfg?.pressure_scale_mv_bar}
            onCommit={commit("pressure_scale_mv_bar")}
            suffix="mV/bar"
          />
          <Field
            label="Pressure offset"
            hint="Added after the electrical conversion. If the sensor reads 6 bar and the group gauge reads 5, set -1.0. The corrected value drives pressure control and telemetry."
            value={cfg?.pressure_offset_bar}
            onCommit={commit("pressure_offset_bar")}
            suffix="bar"
            signed
          />
        </Fold>

        <Fold title="Pump" summary={cfg ? `${formatDecimal(cfg.pump_min_pct, 0)}–${formatDecimal(cfg.pump_cap_pct, 0)}%` : undefined}>
          <Field
            label="Minimum"
            hint="Below this the ULKA buzzes without moving water. Under pressure control anything under it rounds down to OFF — and a flow limit asks for about 28 % at rest, so with this at 50 the pump never starts and the shot aborts. Set it to 0 before using a flow limit or a ramp."
            value={cfg?.pump_min_pct}
            onCommit={commit("pump_min_pct")}
            suffix="%"
          />
          <Field
            label="Cap"
            hint="Fixed at 90. The firmware clamps this independently in the dimmer driver — this display is a convenience, not the limit."
            value={cfg?.pump_cap_pct}
            onCommit={() => undefined}
            editable={false}
            suffix="%"
          />
        </Fold>

        <Fold title="PID — brew">
          <Field label="kp" value={cfg?.pid_kp} onCommit={commit("pid_kp")} />
          <Field label="ki" value={cfg?.pid_ki} onCommit={commit("pid_ki")} />
          <Field label="kd" value={cfg?.pid_kd} onCommit={commit("pid_kd")} />
          <Field label="kff" hint="Feed-forward from pump power." value={cfg?.pid_kff} onCommit={commit("pid_kff")} />
        </Fold>

        <Fold title="PID — steam">
          <p className="text-xs/[18px] text-dim">
            Steam controls on the top probe, which moves nearly three times faster. Only kd
            differs from the brew set, and it is double: steam overshoot is stored-energy coast,
            and derivative action is what cuts the heater early enough to absorb it.
          </p>
          <Field label="kp" value={cfg?.pid_steam_kp} onCommit={commit("pid_steam_kp")} />
          <Field label="ki" value={cfg?.pid_steam_ki} onCommit={commit("pid_steam_ki")} />
          <Field label="kd" value={cfg?.pid_steam_kd} onCommit={commit("pid_steam_kd")} />
        </Fold>

        <JournalLinkFold host={host} />

        <Fold title="Connection" summary={host}>
          <p className="text-xs/[18px] text-dim">
            The machine serves this page, so the browser already knows the right host and this
            rarely needs touching. A raw IP address is a reliable fallback if the .local name
            does not resolve on your network — mDNS is the client's business, not the machine's.
          </p>
          <div className="flex items-center gap-2.5">
            <label className="min-w-0 flex-1 text-[15px]">Host</label>
            <input
              value={hostText}
              onChange={(e) => setHostText(e.target.value)}
              onBlur={() => hostText !== host && setHost(hostText)}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              placeholder={DEFAULT_HOST}
              className="h-10 w-[190px] shrink-0 rounded-sm border border-line-strong bg-card shadow-well px-2.5 font-mono text-[15px] outline-none focus:border-accent"
            />
          </div>
        </Fold>

        <About />

        <Button label="Reload from machine" tone="plain" onClick={() => void refresh(true)} />
      </Body>
    </Screen>
  );
}

/** The journal the panel reads recipes from and uploads shots to.
 *
 * Saved by a button, not on blur like every Field here: the machine refuses
 * half a link, so committing the URL before the token is pasted would always
 * fail. One PUT, one NVS write, both fields together. The firmware only keeps
 * these — the page makes the journal calls (docs/06-roadmap.md). */
function JournalLinkFold({ host }: { host: string }) {
  const link = useRecipes((x) => x.link);
  const source = useRecipes((x) => x.source);
  const readOnly = useRecipes((x) => x.readOnly);
  const syncing = useRecipes((x) => x.syncing);
  const count = useRecipes((x) => x.recipes.length);
  const error = useRecipes((x) => x.error);
  const setLink = useRecipes((x) => x.setLink);
  const sync = useRecipes((x) => x.sync);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /* Follow the machine's copy until the operator starts typing over it. */
  useEffect(() => {
    if (link) {
      setUrl(link.url);
      setToken(link.token);
    }
  }, [link]);

  const save = (next: { url: string; token: string }) => {
    setBusy(true);
    setNote(null);
    setLink(host, { url: next.url.trim(), token: next.token.trim() })
      .then(() => setNote({ ok: true, text: next.url ? "Saved to the machine." : "Unlinked." }))
      .catch((e: unknown) => setNote({ ok: false, text: e instanceof Error ? e.message : "Save failed" }))
      .finally(() => setBusy(false));
  };

  const status =
    source !== "journal"
      ? "not linked"
      : syncing
        ? "syncing…"
        : readOnly
          ? "offline — cached copy"
          : `${count} recipe${count === 1 ? "" : "s"}`;
  const input =
    "h-10 w-full rounded-sm border border-line-strong bg-card shadow-well px-2.5 font-mono text-[14px] outline-none focus:border-accent";

  return (
    <Fold title="Journal" summary={status}>
      <p className="text-xs/[18px] text-dim">
        Link the shot journal and it becomes the recipe library, and finished shots upload with one
        press. Generate the token on the journal's Account → Devices. It is stored on the machine,
        so every browser that opens this page uses it — and anyone on this Wi-Fi can read it, which
        is why it opens only recipes and shot upload. Revoke it there.
      </p>
      <label className="flex flex-col gap-1.5 text-[15px]">
        Journal URL
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://journal.example"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          className={input}
        />
      </label>
      <label className="flex flex-col gap-1.5 text-[15px]">
        Device token
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="pjt_…"
          autoComplete="off"
          spellCheck={false}
          className={input}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button label={busy ? "Saving…" : "Save"} onClick={() => save({ url, token })} disabled={busy || url.trim() === "" || token.trim() === ""} />
        <Button label="Test" tone="plain" onClick={() => void sync()} disabled={busy || source !== "journal"} />
        {source === "journal" && <Button label="Unlink" tone="plain" onClick={() => save({ url: "", token: "" })} disabled={busy} />}
      </div>
      {note !== null && <p className={cx("text-xs", note.ok ? "text-ok-ink" : "text-hot-ink")}>{note.text}</p>}
      {source === "journal" && readOnly && !syncing && error !== null && <p className="text-xs text-hot-ink">{error}</p>}
    </Fold>
  );
}

/** A group inside a card that starts closed: the fields most people set once,
 *  kept a tap away rather than in the scroll. Native <details>, so it is
 *  keyboard-reachable and survives find-in-page for free. */
function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-line pt-3">
      <summary className="flex cursor-pointer items-center gap-2 text-[15px] text-text">
        <span className="flex-1">{title}</span>
        <span className="text-dim transition-transform group-open:rotate-90">
          <I.ChevronRight size={14} />
        </span>
      </summary>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </details>
  );
}

/** A whole section that starts closed — calibration, the pump, the PID gains:
 *  set once at commissioning, dangerous to nudge by accident on the way to the
 *  setpoint. `summary` is the one figure worth seeing without opening it. */
function Fold({
  title,
  summary,
  children,
}: {
  title: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-md border border-line bg-card shadow-raised">
      <summary className="flex min-h-[52px] cursor-pointer items-center gap-3 px-4">
        <span className="flex-1 text-[15px]">{title}</span>
        {summary !== undefined ? (
          <span className="min-w-0 truncate font-mono text-[13px] text-faint">{summary}</span>
        ) : null}
        <span className="text-dim transition-transform group-open:rotate-90">
          <I.ChevronRight size={14} />
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line p-4">{children}</div>
    </details>
  );
}

const THEME_OPTIONS: { value: ThemePref; label: ReactNode }[] = [
  { value: "light", label: <><I.Sun size={13} />Light</> },
  { value: "dark", label: <><I.Moon size={13} />Dark</> },
  { value: "system", label: <><I.Monitor size={13} />System</> },
];

/** Light, dark or the OS. Kept in localStorage by src/theme.ts, never sent to
 *  the machine — see app/AGENTS.md, "Display preferences stay in the browser". */
function ThemeChoice() {
  const pref = useTheme((x) => x.pref);
  const setPref = useTheme((x) => x.setPref);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[15px]">Appearance</span>
      <Segmented label="Appearance" value={pref} options={THEME_OPTIONS} onChange={setPref} />
    </div>
  );
}

const DEPTH_OPTIONS: { value: Depth; label: ReactNode }[] = [
  { value: "simple", label: "Simple" },
  { value: "barista", label: "Barista" },
];

/** How much Live shows — the same switch as the one in Live's header, and the
 *  same store (src/depth.ts). Here as well because Settings is where someone
 *  looks for "why does my screen look different". */
function DepthChoice() {
  const depth = useDepth((x) => x.depth);
  const setDepth = useDepth((x) => x.setDepth);
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[15px]">Live screen</span>
      <Segmented label="Live screen" value={depth} options={DEPTH_OPTIONS} onChange={setDepth} />
      <Hint>
        Simple shows what the machine is doing, the mode, the recipe and start. Barista adds the heater, pump and
        pressure bars, the three shot clocks and the graph.
      </Hint>
    </div>
  );
}
