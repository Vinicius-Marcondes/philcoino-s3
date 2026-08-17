import { useEffect, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { Body, Button, Card, ErrorBanner, Header, Screen } from "../../components/Common";
import type { Config } from "../../api/types";
import { DEFAULT_HOST, useMachine } from "../../store/machine";
import { useTheme } from "../../theme";

type Key = keyof Config;

/** Writes on blur, not on keystroke: every PATCH commits to NVS, which disables
 *  the flash cache for tens of milliseconds. Debouncing a slider would still be
 *  dozens of writes; blur is one. */
function Field({
  label,
  hint,
  value,
  onCommit,
  editable = true,
  suffix,
}: {
  label: string;
  hint?: string;
  value: number | undefined;
  onCommit: (v: number) => void;
  editable?: boolean;
  suffix?: string;
}) {
  const t = useTheme();
  const [text, setText] = useState(value === undefined ? "" : String(value));

  /* Follow the machine when it disagrees — values are CLAMPED rather than
   * rejected, so what comes back may differ from what was typed, and the field
   * must show what was actually stored. */
  useEffect(() => {
    setText(value === undefined ? "" : String(value));
  }, [value]);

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
        onBlur={() => {
          const v = Number(text);
          if (Number.isFinite(v) && v !== value) onCommit(v);
          else setText(value === undefined ? "" : String(value));
        }}
        keyboardType="decimal-pad"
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
}

export default function Settings() {
  const t = useTheme();
  const cfg = useMachine((x) => x.config);
  const patch = useMachine((x) => x.patchConfig);
  const host = useMachine((x) => x.host);
  const setHost = useMachine((x) => x.setHost);
  const refresh = useMachine((x) => x.refreshConfig);

  const [hostText, setHostText] = useState(host);
  useEffect(() => setHostText(host), [host]);

  const set = (k: Key) => (v: number) => patch({ [k]: v } as Partial<Config>);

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
          <Field label="Brew setpoint" value={cfg?.brew_setpoint_c} onCommit={set("brew_setpoint_c")} suffix="°C" />
          <Field label="Steam setpoint" value={cfg?.steam_setpoint_c} onCommit={set("steam_setpoint_c")} suffix="°C" />
          <Field
            label="Brew offset"
            hint="Both probes read boiler metal, not water. Subtracted from the raw reading before anything else sees it."
            value={cfg?.brew_offset_c}
            onCommit={set("brew_offset_c")}
            suffix="°C"
          />
          <Field label="Steam offset" value={cfg?.steam_offset_c} onCommit={set("steam_offset_c")} suffix="°C" />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Shot</Text>
          <Field label="Preinfusion power" value={cfg?.preinfusion_pct} onCommit={set("preinfusion_pct")} suffix="%" />
          <Field label="Preinfusion time" value={cfg?.preinfusion_s} onCommit={set("preinfusion_s")} suffix="s" />
          <Field label="Extraction power" value={cfg?.extract_pct} onCommit={set("extract_pct")} suffix="%" />
          <Field label="Default target" value={cfg?.shot_target_g} onCommit={set("shot_target_g")} suffix="g" />
          <Field
            label="Stop lead"
            hint="Stops this far short to allow for drip after the pump cuts. ~2 g with a puck, ~4 g free-flowing."
            value={cfg?.stop_lead_g}
            onCommit={set("stop_lead_g")}
            suffix="g"
          />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Pump</Text>
          <Field
            label="Minimum"
            hint="Below this the ULKA buzzes without moving water."
            value={cfg?.pump_min_pct}
            onCommit={set("pump_min_pct")}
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
          <Text style={[s.h, { color: t.text }]}>PID — brew</Text>
          <Field label="kp" value={cfg?.pid_kp} onCommit={set("pid_kp")} />
          <Field label="ki" value={cfg?.pid_ki} onCommit={set("pid_ki")} />
          <Field label="kd" value={cfg?.pid_kd} onCommit={set("pid_kd")} />
          <Field label="kff" hint="Feed-forward from pump power." value={cfg?.pid_kff} onCommit={set("pid_kff")} />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>PID — steam</Text>
          <Text style={[s.hint, { color: t.dim }]}>
            Steam controls on the top probe, which moves nearly three times faster. Only kd
            differs from the brew set, and it is double: steam overshoot is stored-energy coast,
            and derivative action is what cuts the heater early enough to absorb it.
          </Text>
          <Field label="kp" value={cfg?.pid_steam_kp} onCommit={set("pid_steam_kp")} />
          <Field label="ki" value={cfg?.pid_steam_ki} onCommit={set("pid_steam_ki")} />
          <Field label="kd" value={cfg?.pid_steam_kd} onCommit={set("pid_steam_kd")} />
        </Card>

        <Button label="Reload from machine" onPress={refresh} />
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
