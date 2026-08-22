import { memo, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { Body, Button, Card, ErrorBanner, Header, Screen } from "../../components/Common";
import { formatDecimal, parseDecimal } from "../../format";
import { useMachine } from "../../store/machine";
import { useTheme } from "../../theme";

/* Subscribes to telemetry ITSELF rather than letting the screen do it.
 *
 * Frames arrive at 10 Hz, and a screen-level subscription re-rendered the
 * calibration field below on every one of them — a controlled TextInput
 * re-rendered that often has its caret yanked back before you can place it, so
 * the mass could not be edited, only retyped from scratch. Keeping the
 * subscription down here means the 10 Hz churn re-renders one Text and
 * nothing else. */
const LiveWeight = memo(function LiveWeight() {
  const t = useTheme();
  const weight = useMachine((x) => x.telemetry?.weight_g);
  return (
    <Text style={[s.big, { color: t.text }]}>
      {formatDecimal(weight, 2)}
      <Text style={s.unit}> g</Text>
    </Text>
  );
});

export default function Scale() {
  const t = useTheme();
  const cfg = useMachine((x) => x.config);
  const tare = useMachine((x) => x.tare);
  const calibrate = useMachine((x) => x.calibrate);

  const [known, setKnown] = useState(() => formatDecimal(121.6, 1));
  const [busy, setBusy] = useState<null | string>(null);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const knownG = parseDecimal(known);
  const knownValid = Number.isFinite(knownG) && knownG > 0;

  return (
    <Screen>
      <Header title="Scale" />
      <ErrorBanner />
      <Body>
        <Card>
          <LiveWeight />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Tare</Text>
          <Text style={[s.p, { color: t.dim }]}>
            Zeroes the scale with whatever is on it now. Averages several readings, so it takes
            about a second.
          </Text>
          <Button
            label={busy === "tare" ? "Taring…" : "Tare"}
            disabled={busy !== null}
            onPress={() => run("tare", tare)}
          />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Calibrate</Text>
          <Text style={[s.p, { color: t.dim }]}>
            Tare with the scale empty first, then place a known mass and enter its weight.
          </Text>
          <View style={s.row}>
            <TextInput
              value={known}
              onChangeText={setKnown}
              keyboardType="decimal-pad"
              style={[s.input, { color: t.text, borderColor: t.line, backgroundColor: t.bg }]}
            />
            <Text style={[s.p, { color: t.dim }]}>grams</Text>
          </View>
          <Button
            label={busy === "cal" ? "Calibrating…" : "Calibrate"}
            disabled={busy !== null || !knownValid}
            onPress={() => run("cal", () => calibrate(knownG))}
          />
        </Card>

        <Card>
          <Text style={[s.h, { color: t.text }]}>Current calibration</Text>
          <Text style={[s.mono, { color: t.dim }]}>
            factor {formatDecimal(cfg?.scale_factor, 3)} counts/g{"\n"}
            offset {cfg?.scale_offset ?? "—"} counts
          </Text>
          {/* Moving the cell or its cable shifts the reading enough to need a
              full recalibration — worth saying where someone will see it. */}
          <Text style={[s.p, { color: t.dim }]}>
            Redo both after moving the scale or rerouting its cable: cable tension pulls on the
            load cell and shifts the zero.
          </Text>
        </Card>
      </Body>
    </Screen>
  );
}

const s = StyleSheet.create({
  big: { fontSize: 64, fontWeight: "200", fontVariant: ["tabular-nums"], textAlign: "center" },
  unit: { fontSize: 24, fontWeight: "400" },
  h: { fontSize: 17, fontWeight: "600" },
  p: { fontSize: 14, lineHeight: 20 },
  mono: { fontSize: 14, fontVariant: ["tabular-nums"], lineHeight: 20 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  input: {
    flex: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 17,
    fontVariant: ["tabular-nums"],
  },
});
