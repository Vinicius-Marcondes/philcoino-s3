import { memo, useState } from "react";

import { Body, Button, Card, ErrorBanner, Header, Hint, Screen } from "../components/Common";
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
    <span className="text-center font-mono text-[68px] font-light leading-none tracking-[-0.04em] tabular-nums sm:text-[72px]">
      {formatDecimal(weight, 2)}
      <span className="ml-1 text-2xl tracking-normal text-dim">g</span>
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
        <Card className="items-center gap-5 py-7">
          <span className="label">On the scale</span>
          <LiveWeight />
          <div className="flex w-full flex-col gap-2">
            <Button
              label={busy === "tare" ? "Taring…" : "Tare"}
              disabled={busy !== null}
              onClick={() => void run("tare", tare)}
            />
            <Hint>
              Zeroes the scale with whatever is on it now. Averages several readings, so it takes
              about a second.
            </Hint>
          </div>
        </Card>

        <Card title="Calibrate">
          <Hint>Tare with the scale empty first, then place a known mass and enter its weight.</Hint>
          <div className="flex items-center gap-2">
            <label className="relative flex min-w-0 flex-1">
              <input
                value={known}
                onChange={(e) => setKnown(e.target.value)}
                inputMode="decimal"
                aria-label="Known mass in grams"
                className="h-12 w-full rounded-sm border border-line-strong bg-card shadow-well pl-3.5 pr-10 font-mono text-[17px] tabular-nums outline-none focus:border-accent"
              />
              <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center font-mono text-[13px] text-faint">
                g
              </span>
            </label>
            <Button
              label={busy === "cal" ? "Calibrating…" : "Calibrate"}
              tone="plain"
              disabled={busy !== null || !knownValid}
              onClick={() => void run("cal", () => calibrate(knownG))}
            />
          </div>
        </Card>

        <Card title="Current calibration">
          <dl className="-my-1 divide-y divide-line">
            <div className="flex items-baseline justify-between py-2.5">
              <dt className="text-sm text-dim">Factor</dt>
              <dd className="font-mono text-sm tabular-nums">{formatDecimal(cfg?.scale_factor, 3)} counts/g</dd>
            </div>
            <div className="flex items-baseline justify-between py-2.5">
              <dt className="text-sm text-dim">Offset</dt>
              <dd className="font-mono text-sm tabular-nums">{cfg?.scale_offset ?? "—"} counts</dd>
            </div>
          </dl>
          {/* Moving the cell or its cable shifts the reading enough to need a
              full recalibration — worth saying where someone will see it. */}
          <Hint>
            Redo both after moving the scale or rerouting its cable: cable tension pulls on the
            load cell and shifts the zero.
          </Hint>
        </Card>
      </Body>
    </Screen>
  );
}
