import { Pressable, StyleSheet, Text, View } from "react-native";

import { Body, Button, Card, ErrorBanner, Header, Screen } from "../../components/Common";
import { formatClock, formatDecimal, formatDuration } from "../../format";
import { useMachine } from "../../store/machine";
import { SELECTABLE_MODES, type SelectableMode, type ShotPhase } from "../../api/types";
import { state, useTheme } from "../../theme";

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
 */
function Clock({ label, ms, live }: { label: string; ms: number | undefined; live: boolean }) {
  const t = useTheme();
  return (
    <View style={s.clock}>
      <Text style={[s.clockLabel, { color: live ? t.accent : t.dim }]}>{label}</Text>
      <Text style={[s.clockValue, { color: live ? t.accent : t.text }]}>{formatClock(ms ?? 0)}</Text>
    </View>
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

function Bar({ label, value, pct, color }: { label: string; value: string; pct: number; color: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <View style={s.barRow}>
        <Text style={[s.barLabel, { color: t.dim }]}>{label}</Text>
        <Text style={[s.barValue, { color: t.text }]}>{value}</Text>
      </View>
      <View style={[s.barTrack, { backgroundColor: t.line }]}>
        <View style={[s.barFill, { width: `${Math.max(0, Math.min(100, pct))}%`, backgroundColor: color }]} />
      </View>
    </View>
  );
}

export default function Live() {
  const t = useTheme();
  const tel = useMachine((x) => x.telemetry);
  const cfg = useMachine((x) => x.config);
  const setMode = useMachine((x) => x.setMode);
  const startShot = useMachine((x) => x.startShot);
  const stopShot = useMachine((x) => x.stopShot);
  const clearFault = useMachine((x) => x.clearFault);
  const cooldown = useMachine((x) => x.cooldown);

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
            <Text style={[s.faultCode, { color: state.bad }]}>{tel.fault}</Text>
            <Text style={[s.faultText, { color: t.text }]}>
              {faultText(tel.fault, cfg?.steam_timeout_s)}
            </Text>
            <Text style={[s.faultText, { color: t.dim }]}>
              The heater and pump are off. If the cause is still present it will latch again
              immediately, which means the fault is real rather than stale.
            </Text>
            <Text style={[s.readout, { color: t.dim }]}>
              brew {n(tel.brew_c, 2)} °C   steam {n(tel.steam_c, 2)} °C
            </Text>
            <Button label="Clear fault" tone="danger" onPress={clearFault} />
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
          <Text style={[s.big, { color: t.text }]}>{n(tel?.brew_c, 1)}<Text style={s.unit}> °C</Text></Text>
          <Text style={[s.readout, { color: t.dim }]}>
            setpoint {n(tel?.setpoint_c, 1)} °C
          </Text>
          <Text style={[s.secondary, { color: mode === "steam" ? state.hot : t.dim }]}>
            {n(tel?.steam_c, 1)} °C steam
          </Text>
          {/* Only while steaming, and only when the feature is on: a session
              budget of 0 s used means it has not been enabled. The pump reads
              3 % on the bar below during a dose, which is easy to miss. */}
          {mode === "steam" && (cfg?.steam_fill_pct ?? 0) > 0 ? (
            <Text style={[s.secondary, { color: tel?.steam_fill ? t.accent : t.dim }]}>
              {tel?.steam_fill ? "filling" : "fill idle"} · {n(tel?.steam_fill_s, 0)} of{" "}
              {n(cfg?.steam_fill_max_s, 0)} s used
            </Text>
          ) : null}
        </Card>

        <Card>
          <Bar label="heater" value={`${Math.round((tel?.heater ?? 0) * 100)}%`}
               pct={(tel?.heater ?? 0) * 100} color={state.hot} />
          <Bar label="pump" value={`${tel?.pump_pct ?? 0}%`}
               pct={tel?.pump_pct ?? 0} color={t.accent} />
          {/* null means the transducer is not reporting. Show that as "—"
              rather than 0 bar: a machine at rest also reads 0, and the two
              must not look the same. It is a state, not an error, so no
              banner — the machine is still perfectly usable open-loop. */}
          <Bar
            label={target > 0 ? `pressure → ${n(target, 1)} bar` : "pressure"}
            value={bar === null ? "—" : `${n(bar, 1)} bar`}
            pct={bar === null ? 0 : (bar / PRESSURE_FULL_SCALE_BAR) * 100}
            color={bar !== null && bar > PRESSURE_WARN_BAR ? state.hot : t.accent}
          />
        </Card>

        <Card>
          <View style={s.shotRow}>
            <Text style={[s.shotWeight, { color: t.text }]}>{n(tel?.weight_g, 2)} g</Text>
            {PHASE_TEXT[phase] ? (
              <Text style={[s.readout, s.phase, { color: t.accent }]}>{PHASE_TEXT[phase]}</Text>
            ) : null}
          </View>

          {/* The split, straight from telemetry — no setInterval and no
              Date.now() anywhere in this app. The firmware owns the clock, it
              publishes at 10 Hz, and it FREEZES these three at the ending, so
              the finished shot's times stay on screen instead of blanking to
              0:00 at the one moment they are worth reading. */}
          <View style={[s.clockRow, { borderTopColor: t.line }]}>
            <Clock label="pre-infusion" ms={shot?.preinfusion_ms} live={phase === "preinfusion" || phase === "soak"} />
            <Clock label="extraction"   ms={shot?.extraction_ms}  live={phase === "extracting"} />
            <Clock label="total"        ms={shot?.elapsed_ms}     live={false} />
          </View>

          {shot?.active ? (
            <Text style={[s.readout, { color: t.dim }]}>
              {n(shot.delivered_g, 2)} g delivered → {n(shot.target, 1)} g
              {shot.disturbed ? "   ⚠ scale disturbed" : ""}
            </Text>
          ) : (
            <Text style={[s.readout, { color: t.dim }]}>
              last shot: {shot?.last_end ?? "none"}
              {shot && shot.last_end !== "none" ? `   ${n(shot.net_g, 1)} g in the cup` : ""}
            </Text>
          )}
        </Card>

        <View style={s.segment}>
          {SELECTABLE_MODES.map((m: SelectableMode) => {
            const active = mode === m;
            return (
              <Pressable
                key={m}
                onPress={() => setMode(m)}
                disabled={busy}
                style={[
                  s.segmentItem,
                  { backgroundColor: active ? t.accent : t.card, borderColor: t.line,
                    opacity: busy ? 0.4 : 1 },
                ]}
              >
                <Text style={{ color: active ? "#fff" : t.text, fontWeight: "600", fontSize: 15 }}>
                  {m}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {mode === "cooldown" ? (
          <Card>
            <Text style={[s.readout, { color: t.text }]}>
              Cooling the boiler back to brew temperature. The pump is running and the heater
              is off.
            </Text>
          </Card>
        ) : null}

        {/* Single-boiler machines have to flush to get from steam temperature
            back to brew. Offered whenever the boiler is well above setpoint,
            not only straight after steaming. */}
        {tooHotToBrew && !shot?.active && mode !== "cooldown" ? (
          <Button label="Cool down for brewing" onPress={cooldown} />
        ) : null}

        <Button
          big
          label={shot?.active ? "STOP" : "START SHOT"}
          tone={shot?.active ? "danger" : "go"}
          disabled={!shot?.active && mode !== "brew"}
          onPress={() => (shot?.active ? stopShot() : startShot())}
        />
        {!shot?.active && mode !== "brew" ? (
          <Text style={[s.hint, { color: t.dim }]}>Switch to brew to pull a shot.</Text>
        ) : null}
      </Body>
    </Screen>
  );
}

const s = StyleSheet.create({
  big: { fontSize: 68, fontWeight: "200", fontVariant: ["tabular-nums"] },
  unit: { fontSize: 24, fontWeight: "400" },
  secondary: { fontSize: 20, fontVariant: ["tabular-nums"] },
  readout: { fontSize: 14, fontVariant: ["tabular-nums"] },
  shotRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  shotWeight: { fontSize: 34, fontWeight: "300", fontVariant: ["tabular-nums"] },

  /* Shrinks and right-aligns so a long phase name wraps under itself rather
     than pushing the weight off the left edge on a narrow phone. */
  phase: { flexShrink: 1, textAlign: "right" },

  clockRow: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 },
  /* Equal thirds rather than space-between, so the columns hold still as the
     digits change instead of shuffling sideways every time one rolls over. */
  clock: { flex: 1, gap: 2 },
  clockLabel: { fontSize: 12 },
  clockValue: { fontSize: 22, fontWeight: "300", fontVariant: ["tabular-nums"] },

  barRow: { flexDirection: "row", justifyContent: "space-between" },
  barLabel: { fontSize: 13 },
  barValue: { fontSize: 13, fontVariant: ["tabular-nums"] },
  barTrack: { height: 8, borderRadius: 4, overflow: "hidden" },
  barFill: { height: 8, borderRadius: 4 },

  segment: { flexDirection: "row", gap: 8 },
  segmentItem: {
    flex: 1, alignItems: "center", paddingVertical: 12,
    borderRadius: 10, borderWidth: StyleSheet.hairlineWidth,
  },

  faultCode: { fontSize: 28, fontWeight: "700" },
  faultText: { fontSize: 15, lineHeight: 21 },
  hint: { fontSize: 13, textAlign: "center" },
});
