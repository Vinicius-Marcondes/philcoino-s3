import { memo, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import type { KeyboardTypeOptions } from "react-native";

import { Body, Button, Card, ErrorBanner, Header, Screen } from "../../components/Common";
import type { Config } from "../../api/types";
import { formatDecimal, parseDecimal } from "../../format";
import { DEFAULT_HOST, useMachine } from "../../store/machine";
import { useTheme } from "../../theme";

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
    fn = (v: number) => useMachine.getState().patchConfig({ [k]: v } as Partial<Config>);
    committers.set(k, fn);
  }
  return fn;
};

/* No React Native keyboard type is "signed decimal". The iOS decimal-pad has
 * no minus key at all, so a field whose firmware bound is genuinely negative —
 * the sensor offsets — has to give up the tidy keypad for one that has a "-" on
 * it. Android's "numeric" IS decimal-pad plus the signed flag, which is the
 * whole difference between the two there; iOS has no such thing, hence
 * numbers-and-punctuation and the ABC key that comes with it. Junk typed on it
 * parses to NaN and the field reverts on blur, exactly as it always has. */
const SIGNED_KEYBOARD = Platform.select<KeyboardTypeOptions>({
  ios: "numbers-and-punctuation",
  /* react-native-web maps keyboardType to inputMode, and "numeric" there means
   * a digits-only touch keypad with no minus key — same trap as iOS, so the
   * signed fields need the plain keyboard on web too. Harmless on a laptop,
   * which is what the web UI is mostly for, and necessary on a phone browser. */
  web: "default",
  default: "numeric",
});

/** Writes on blur, not on keystroke: every PATCH commits to NVS, which disables
 *  the flash cache for tens of milliseconds. Debouncing a slider would still be
 *  dozens of writes; blur is one.
 *
 *  MEMOISED, and it has to be. Telemetry arrives at 10 Hz and this screen
 *  subscribes to it for the live millivolt readout, so the screen re-renders
 *  every 100 ms. A controlled TextInput re-rendered that often has its caret
 *  yanked back before the user can place it — you could not tap the end of a
 *  number to edit it, only select-all and retype. Every prop below is a
 *  literal or a stable committer, so the memo actually holds. */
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
  const t = useTheme();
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
    <View style={s.field}>
      <View style={{ flex: 1 }}>
        <Text style={[s.label, { color: t.text }]}>{label}</Text>
        {hint ? <Text style={[s.hint, { color: t.dim }]}>{hint}</Text> : null}
      </View>
      <TextInput
        value={text}
        editable={editable}
        onChangeText={setText}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          const v = parseDecimal(text);
          if (Number.isFinite(v) && v !== value) onCommit(v);
          else setText(formattedValue);
        }}
        keyboardType={signed ? SIGNED_KEYBOARD : "decimal-pad"}
        style={[
          s.input,
          {
            color: editable ? t.text : t.dim,
            borderColor: t.line,
            backgroundColor: editable ? t.bg : "transparent",
          },
        ]}
      />
      {suffix ? <Text style={[s.suffix, { color: t.dim }]}>{suffix}</Text> : null}
    </View>
  );
});

/** A labelled switch. Used where a setting is genuinely on/off rather than a
 *  number, so the user is not expected to know that some magic value disables
 *  a feature. */
function Toggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  const t = useTheme();
  return (
    <View style={s.field}>
      <View style={{ flex: 1 }}>
        <Text style={[s.label, { color: t.text }]}>{label}</Text>
        {hint ? <Text style={[s.hint, { color: t.dim }]}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
  );
}

export default function Settings() {
  const t = useTheme();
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
        <Card>
          <Text style={[s.h, { color: t.text }]}>Connection</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            A raw IP address bypasses both the Local Network permission and App Transport
            Security, so it is a genuinely reliable fallback if the .local name misbehaves.
          </Text>
          <View style={s.field}>
            <Text style={[s.label, { flex: 1, color: t.text }]}>Host</Text>
            <TextInput
              value={hostText}
              onChangeText={setHostText}
              onBlur={() => hostText !== host && setHost(hostText)}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={DEFAULT_HOST}
              placeholderTextColor={t.dim}
              style={[s.input, s.inputWide, { color: t.text, borderColor: t.line, backgroundColor: t.bg }]}
            />
          </View>
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Temperature</Text>
          <Field label="Brew setpoint" value={cfg?.brew_setpoint_c} onCommit={commit("brew_setpoint_c")} suffix="°C" />
          <Field label="Steam setpoint" value={cfg?.steam_setpoint_c} onCommit={commit("steam_setpoint_c")} suffix="°C" />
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
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Shot</Text>
          <Toggle
            label="Preinfusion"
            hint="Wets the puck at low power before extraction proper."
            value={preinfusionOn}
            onChange={(on) => patch({ preinfusion_s: on ? lastPreinfusionS || 6 : 0 })}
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

        <Card>
          <Text style={[s.h, { color: t.text }]}>Pressure</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            Holds a target pressure through the shot instead of a fixed pump percentage.
            With this off, both phases run open-loop on their percentages above.
          </Text>
          {noSensor ? (
            <Text style={[s.hint, { color: t.dim }]}>
              No transducer reading right now — pressure control stays off until there is one.
              The machine still brews normally.
            </Text>
          ) : null}
          <Toggle
            label="Pressure control"
            hint="Both phases. Off restores the fixed percentages."
            value={pressureOn}
            onChange={(on) =>
              patch({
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
            label="Flow per stroke"
            hint="Millilitres the pump moves per stroke at zero pressure. PER-PUMP, and the control model is wrong without it — the default is Gaggiuino's ULKA figure, not a measurement of yours."
            value={cfg?.pump_flow_at_zero}
            onCommit={commit("pump_flow_at_zero")}
            suffix="ml"
          />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Pressure calibration</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            Neither needs a reference gauge. Set the zero from the live millivolts with the
            machine at rest, and the scale from the divider's measured resistors.
          </Text>
          <Text style={[s.hint, { color: t.dim }]}>
            Reading now: {pressureMv ?? "—"} mV
          </Text>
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
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Pump</Text>
          <Field
            label="Minimum"
            hint="Below this the ULKA buzzes without moving water."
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
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Steam water fill</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            While steaming, injects a trickle of water so a 100 ml boiler does not run its
            level down. It cannot raise steam pressure — cold water lowers it briefly — what it
            buys is keeping the element submerged and having water left to boil.
          </Text>
          {noSensor ? (
            <Text style={[s.hint, { color: t.dim }]}>
              No transducer reading right now, so nothing will be injected. The trigger is a
              pressure reading and there is deliberately no timer fallback.
            </Text>
          ) : null}
          <Toggle
            label="Water fill"
            hint="Off by default. Set the threshold below before turning it on."
            value={fillOn}
            onChange={(on) => patch({ steam_fill_pct: on ? lastFillPct || 3 : 0 })}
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
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>PID — brew</Text>
          <Field label="kp" value={cfg?.pid_kp} onCommit={commit("pid_kp")} />
          <Field label="ki" value={cfg?.pid_ki} onCommit={commit("pid_ki")} />
          <Field label="kd" value={cfg?.pid_kd} onCommit={commit("pid_kd")} />
          <Field label="kff" hint="Feed-forward from pump power." value={cfg?.pid_kff} onCommit={commit("pid_kff")} />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>PID — steam</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            Steam controls on the top probe, which moves nearly three times faster. Only kd
            differs from the brew set, and it is double: steam overshoot is stored-energy coast,
            and derivative action is what cuts the heater early enough to absorb it.
          </Text>
          <Field label="kp" value={cfg?.pid_steam_kp} onCommit={commit("pid_steam_kp")} />
          <Field label="ki" value={cfg?.pid_steam_ki} onCommit={commit("pid_steam_ki")} />
          <Field label="kd" value={cfg?.pid_steam_kd} onCommit={commit("pid_steam_kd")} />
        </Card>

        <Button label="Reload from machine" onPress={() => refresh(true)} />
      </Body>
    </Screen>
  );
}

const s = StyleSheet.create({
  h: { fontSize: 17, fontWeight: "600" },
  field: { flexDirection: "row", alignItems: "center", gap: 10 },
  label: { fontSize: 15 },
  hint: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  input: {
    width: 92, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8,
    paddingHorizontal: 10, paddingVertical: 8, fontSize: 16, textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  inputWide: { width: 190, textAlign: "left" },
  suffix: { fontSize: 14, width: 22 },
});
