import { memo, useState } from "react";

import { Body, Button, Card, ErrorBanner, Header, Screen } from "../components/Common";
import { formatDecimal, parseDecimal } from "../format";
import { useMachine } from "../store/machine";

/* Subscribes to telemetry ITSELF rather than letting the screen do it.
 *
 * Frames arrive at 10 Hz, and a screen-level subscription re-rendered the
 * calibration field below on every one of them — a controlled input re-rendered
 * that often has its caret yanked back before you can place it, so the mass
 * could not be edited, only retyped from scratch. Keeping the subscription down
 * here means the 10 Hz churn re-renders one span and nothing else. */
const LiveWeight = memo(function LiveWeight() {
  const weight = useMachine((x) => x.telemetry?.weight_g);
  return (
    <span className="text-center text-[64px] font-extralight tabular-nums">
      {formatDecimal(weight, 2)}
      <span className="text-2xl font-normal"> g</span>
    </span>
  );
});

export function Scale() {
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
          <h2 className="text-[17px] font-semibold">Tare</h2>
          <p className="text-sm/5 text-dim">
            Zeroes the scale with whatever is on it now. Averages several readings, so it takes
            about a second.
          </p>
          <Button
            label={busy === "tare" ? "Taring…" : "Tare"}
            disabled={busy !== null}
            onClick={() => void run("tare", tare)}
          />
        </Card>

        <Card>
          <h2 className="text-[17px] font-semibold">Calibrate</h2>
          <p className="text-sm/5 text-dim">
            Tare with the scale empty first, then place a known mass and enter its weight.
          </p>
          <div className="flex items-center gap-2.5">
            <input
              value={known}
              onChange={(e) => setKnown(e.target.value)}
              inputMode="decimal"
              className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 py-2.5 text-[17px] tabular-nums"
            />
            <span className="text-sm text-dim">grams</span>
          </div>
          <Button
            label={busy === "cal" ? "Calibrating…" : "Calibrate"}
            disabled={busy !== null || !knownValid}
            onClick={() => void run("cal", () => calibrate(knownG))}
          />
        </Card>

        <Card>
          <h2 className="text-[17px] font-semibold">Current calibration</h2>
          <p className="text-sm/5 tabular-nums text-dim">
            factor {formatDecimal(cfg?.scale_factor, 3)} counts/g
            <br />
            offset {cfg?.scale_offset ?? "—"} counts
          </p>
          {/* Moving the cell or its cable shifts the reading enough to need a
              full recalibration — worth saying where someone will see it. */}
          <p className="text-sm/5 text-dim">
            Redo both after moving the scale or rerouting its cable: cable tension pulls on the
            load cell and shifts the zero.
          </p>
        </Card>
      </Body>
    </Screen>
  );
}
