import { useEffect, useState } from "react";
import type { DashboardResponse, DialInPoint, ShotSummary, Spread } from "shared";

import { api } from "../api/client.js";
import { linkProps } from "../router.js";
import { BAR_FULL_SCALE } from "../components/series.js";
import { Sparkline } from "../components/Sparkline.js";
import {
  buttonClass,
  Card,
  cx,
  Empty,
  EndBadge,
  ErrorNote,
  formatWhen,
  Link,
  Num,
  Readout,
  Spinner,
  Stars,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

/* Home is today's work, in the order it is done: the shots still waiting for a
 * write-up first, because taste fades and that is the one job here with a
 * clock on it; then what the current bag is telling you; then the record. */
export function Dashboard() {
  const [d, setD] = useState<DashboardResponse | null>(null);
  const [queue, setQueue] = useState<ShotSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.dashboard().then(setD).catch((e: Error) => setError(e.message));
    void api.shots
      .list({ unjournaled: "1", limit: "5" })
      .then((r) => setQueue(r.shots))
      .catch(() => undefined);
  }, []);

  if (error !== null) return <ErrorNote>{error}</ErrorNote>;
  if (d === null) return <Spinner />;

  if (d.total_shots === 0) {
    return (
      <Card>
        <Empty
          action={
            <a {...linkProps("/upload")} className={buttonClass("accent")}>
              <I.Upload size={14} /> Import shots
            </a>
          }
        >
          <p className="text-base font-medium text-text">Nothing here yet.</p>
          <p className="mt-1">
            Import the CSVs the machine's Save CSV button wrote, and the shots, their curves and
            your notes start here.
          </p>
        </Empty>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div className="flex flex-col gap-1.5">
          <span className="label">
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              day: "numeric",
              month: "long",
            })}
          </span>
          <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.025em] sm:text-[30px]">
            {d.unjournaled === 0
              ? "Every shot is written up."
              : `${d.unjournaled} shot${d.unjournaled === 1 ? " is" : "s are"} waiting for notes.`}
          </h1>
        </div>
        <dl className="flex overflow-hidden rounded-sm border border-line bg-card shadow-raised">
          <Count label="Shots" n={d.total_shots} />
          <Count label="This week" n={d.shots_this_week} />
          <Count label="No notes" n={d.unjournaled} warn={d.unjournaled > 0} />
        </dl>
      </div>

      {queue.length > 0 && <Queue shots={queue} total={d.unjournaled} />}

      <div className="flex flex-wrap gap-6">
        <DialIn d={d} />
        <LastShot d={d} />
      </div>

      <Consistency spreads={d.consistency} />
      <Recent shots={d.recent} />
    </div>
  );
}

function Count({ label, n, warn }: { label: string; n: number; warn?: boolean }) {
  return (
    <div className="border-l border-line px-4 py-2.5 first:border-l-0 sm:px-5">
      <dt className="label text-[10px]">{label}</dt>
      <dd className={cx("mt-0.5 font-mono text-lg font-medium", warn === true && "text-warn-ink")}>
        {n}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------- needs notes -- */

/** The taste answered on the machine's result card, if this shot carries one.
 *  Ingest files it as one of these three tags (server/src/ingest.ts). */
const TASTE_TAGS = ["sour", "just right", "bitter"];
const tasted = (s: ShotSummary): string | undefined => s.tags.find((t) => TASTE_TAGS.includes(t));

function Queue({ shots, total }: { shots: ShotSummary[]; total: number }) {
  const more = total - shots.length;
  return (
    <section
      aria-labelledby="queue"
      className="overflow-hidden rounded-md border border-line bg-card shadow-raised"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-5 py-3.5">
        <span className="h-2 w-2 rounded-full bg-warn ring-4 ring-warn-soft" />
        <h2 id="queue" className="text-[15px] font-semibold">
          Needs notes
        </h2>
        <span className="hidden text-[13px] text-dim sm:inline">
          Taste fades fast — write them up while you remember.
        </span>
        <Link to="/shots?show=unjournaled" className="ml-auto text-[13px]">
          See all
        </Link>
      </header>
      <ul>
        {shots.map((s) => (
          <li key={s.id} className="border-b border-line last:border-0">
            <a
              {...linkProps(`/shots/${s.id}`)}
              className="group flex flex-wrap items-center gap-x-5 gap-y-2 px-5 py-3.5 transition-colors hover:bg-surface-2"
            >
              <span className="w-36">
                <span className="block text-sm font-medium">{formatWhen(s.pulled_at)}</span>
                <span className="block text-xs text-dim">{s.coffee?.name ?? "No bean set"}</span>
                {/* Already half a note: what the person at the machine said.
                    The write-up starts from it rather than from nothing. */}
                {tasted(s) !== undefined && (
                  <span className="mt-0.5 block text-xs text-brass-ink">tasted “{tasted(s)}”</span>
                )}
              </span>
              <span className="w-16 text-sm">
                <Num v={s.duration_s} dp={1} unit="s" />
              </span>
              <span className="w-16 text-sm">
                <Num v={s.yield_g} dp={1} unit="g" />
              </span>
              <EndBadge ended={s.ended} />
              <span
                className={cx(
                  buttonClass("plain", "sm"),
                  "ml-auto group-hover:border-accent group-hover:text-accent",
                )}
              >
                Write up <I.ChevronRight size={12} />
              </span>
            </a>
          </li>
        ))}
        {more > 0 && (
          <li>
            <a
              {...linkProps("/shots?show=unjournaled")}
              className="flex items-center gap-2 px-5 py-3 text-[13px] text-dim hover:text-text"
            >
              <span className="font-mono text-text">+{more}</span> more
            </a>
          </li>
        )}
      </ul>
    </section>
  );
}

/* ---------------------------------------------------------- the dial-in -- */

function DialIn({ d }: { d: DashboardResponse }) {
  const c = d.current_coffee;
  return (
    /* The one featured card on Home, brass-washed: dialling in is the loop the
     * journal exists for, and it is the panel a person should end up at. */
    <section className="flex min-w-0 flex-[3_1_560px] flex-col rounded-md border border-line bg-card bg-[linear-gradient(var(--pc-brass-soft),var(--pc-brass-soft))] shadow-raised">
      <header className="flex items-baseline gap-3 px-5 pb-1 pt-4">
        <h2 className="label">Dialling in</h2>
        {c !== null && (
          <span className="ml-auto text-xs text-dim">
            {d.current_coffee_shots} shot{d.current_coffee_shots === 1 ? "" : "s"} on this bag
          </span>
        )}
      </header>

      {c === null ? (
        <div className="space-y-2 px-5 pb-5 pt-2 text-sm leading-relaxed text-dim">
          <p>
            No bean attached to any shot yet. Add one on the{" "}
            <Link to="/coffees">Beans</Link> page and set it on a few shots — this panel then plots
            how the grind moved the taste.
          </p>
          <p>
            That is the one thing the machine can never tell you: it knows the pressure exactly,
            and it has never heard of your grinder.
          </p>
        </div>
      ) : (
        <>
          <div className="px-5 pb-1">
            <div className="text-xl font-semibold tracking-[-0.015em]">{c.name}</div>
            <div className="mt-0.5 text-[13px] text-dim">
              {[c.roaster, c.origin, c.process, c.roast_date === null ? null : roastedLine(c.roast_date)]
                .filter((x) => x !== null && x !== "")
                .join(" · ")}
            </div>
          </div>
          <Scatter points={d.dial_in} />
          {d.dial_in_hint !== null && (
            <p className="mx-5 mb-5 flex gap-2.5 rounded-sm border border-line bg-surface-2 px-3.5 py-3 text-sm leading-relaxed">
              <span className="mt-0.5 shrink-0 text-accent">
                <I.Bulb />
              </span>
              <span>{d.dial_in_hint}</span>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function roastedLine(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return days >= 0 ? `roasted ${iso}, ${days} day${days === 1 ? "" : "s"} ago` : `roasted ${iso}`;
}

/** Rating against grind, as a scatter.
 *
 * Inline SVG rather than a chart library: a handful of points on two axes does
 * not warrant uPlot, and this way the points can be links.
 *
 * The shaded band is the grind range of the TOP-RATED shots on this bag, drawn
 * only from what is plotted — no fitting, no guess at where the optimum lies
 * between points. It needs three rated shots to appear, because a band drawn
 * around one shot is a circle with ideas.
 */
function Scatter({ points }: { points: DialInPoint[] }) {
  const rated = points.filter((p): p is DialInPoint & { rating: number } => p.rating !== null);
  if (rated.length === 0) {
    return (
      <div className="px-5 py-6 text-sm text-dim">
        No rated shots with a grind setting on this bean yet. Fill in the grind and a rating on a
        few and the pattern shows up here.
      </div>
    );
  }

  const W = 640;
  const H = 210;
  const PAD = { l: 32, r: 12, t: 14, b: 28 };

  const grinds = rated.map((p) => p.grind);
  let lo = Math.min(...grinds);
  let hi = Math.max(...grinds);
  /* A single grind value would divide by zero and stack every point on one x.
   * Widen it so the column sits in the middle and the axis still reads. */
  if (hi - lo < 0.001) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.12;
  lo -= pad;
  hi += pad;

  const x = (g: number) => PAD.l + ((g - lo) / (hi - lo)) * (W - PAD.l - PAD.r);
  const y = (r: number) => PAD.t + ((5 - r) / 4) * (H - PAD.t - PAD.b);

  const best = Math.max(...rated.map((p) => p.rating));
  const top = rated.filter((p) => p.rating === best).map((p) => p.grind);
  const band =
    rated.length >= 3 ? { from: x(Math.min(...top)) - 12, to: x(Math.max(...top)) + 12 } : null;

  return (
    <div className="overflow-x-auto px-3 pb-3 pt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ minWidth: 340 }}>
        {band !== null && (
          <g>
            <rect
              x={band.from}
              y={PAD.t - 6}
              width={band.to - band.from}
              height={H - PAD.t - PAD.b + 12}
              rx="8"
              fill="var(--pc-accent)"
              fillOpacity="0.08"
            />
            <text
              x={(band.from + band.to) / 2}
              y={H - PAD.b + 4}
              textAnchor="middle"
              fontSize="10"
              fill="var(--pc-accent)"
              className="font-mono"
            >
              best {best}★
            </text>
          </g>
        )}
        {[1, 2, 3, 4, 5].map((r) => (
          <g key={r}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(r)} y2={y(r)} stroke="var(--pc-line)" strokeWidth="1" />
            <text x={PAD.l - 10} y={y(r) + 3.5} textAnchor="end" fontSize="10" fill="var(--pc-faint)" className="font-mono">
              {r}
            </text>
          </g>
        ))}
        {[lo + pad, (lo + hi) / 2, hi - pad].map((g, i) => (
          <text key={i} x={x(g)} y={H - 6} textAnchor="middle" fontSize="10" fill="var(--pc-faint)" className="font-mono">
            {g.toFixed(2)}
          </text>
        ))}
        <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="10" fill="var(--pc-faint)" className="font-mono">
          coarser →
        </text>

        {rated.map((p) => (
          <a key={p.id} {...linkProps(`/shots/${p.id}`)}>
            <circle
              cx={x(p.grind)}
              cy={y(p.rating)}
              r="6"
              fill={p.rating >= 4 ? "var(--pc-accent)" : "var(--pc-card)"}
              fillOpacity={p.rating >= 4 ? 0.35 + (p.rating - 3) * 0.3 : 1}
              stroke="var(--pc-accent)"
              strokeWidth="1.5"
              className="cursor-pointer"
            >
              <title>
                {`grind ${p.grind} · ${p.rating}★` +
                  (p.duration_s === null ? "" : ` · ${p.duration_s}s`) +
                  (p.net_g === null ? "" : ` · ${p.net_g}g`)}
              </title>
            </circle>
          </a>
        ))}
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------- the last -- */

function LastShot({ d }: { d: DashboardResponse }) {
  const s = d.last_shot;
  if (s === null) return null;
  const written = s.rating !== null || s.notes !== null;

  return (
    <section className="flex min-w-0 flex-[2_1_340px] flex-col rounded-md border border-line bg-card shadow-raised">
      <header className="flex items-baseline gap-3 px-5 pb-1 pt-4">
        <h2 className="label">Last shot</h2>
        <Link to={`/shots/${s.id}`} className="ml-auto text-[13px]">
          Open
        </Link>
      </header>
      <div className="flex flex-wrap items-center gap-2.5 px-5">
        <span className="text-xl font-semibold tracking-[-0.015em]">{formatWhen(s.pulled_at)}</span>
        <EndBadge ended={s.ended} />
      </div>

      {d.last_shot_pressure !== null && (
        <div className="px-5 pt-4 text-[var(--pc-chart-pressure)]">
          <Sparkline
            values={d.last_shot_pressure.pressure_bar}
            width={320}
            height={64}
            max={BAR_FULL_SCALE}
            className="h-16 w-full"
          />
          <div className="mt-1 flex justify-between font-mono text-[10px] text-faint">
            <span>0 s</span>
            <span>pressure · 0–{BAR_FULL_SCALE} bar</span>
            <span>{s.duration_s === null ? "" : `${s.duration_s.toFixed(0)} s`}</span>
          </div>
        </div>
      )}

      <Readout
        className="mx-5 mt-4"
        size="sm"
        items={[
          { label: "Time", v: s.duration_s, dp: 1, unit: "s" },
          { label: "Yield", v: s.yield_g, dp: 1, unit: "g" },
          { label: "Peak", v: s.peak_bar, dp: 1, unit: "bar" },
        ]}
      />

      <div className="mt-auto px-5 pb-5 pt-4">
        {written ? (
          <div className="border-t border-line pt-3">
            <Stars n={s.rating} />
            {s.notes !== null && <p className="mt-1 line-clamp-3 text-sm text-dim">{s.notes}</p>}
          </div>
        ) : (
          <a {...linkProps(`/shots/${s.id}`)} className={cx(buttonClass("accent"), "w-full")}>
            Write this one up
          </a>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------- how consistent -- */

function Consistency({ spreads }: { spreads: Spread[] }) {
  return (
    <Card
      title="How repeatable"
      right={<span className="text-xs text-dim">last 20 shots · mean ± sd</span>}
    >
      {/* Hairlines between cells as the gap showing through, so they stay
          right whether the grid is one, two or four columns wide. */}
      <div className="grid gap-px overflow-hidden rounded-b-md bg-line sm:grid-cols-2 lg:grid-cols-4">
        {spreads.map((s) => (
          <div key={s.label} className="flex flex-col gap-1.5 bg-card px-5 py-4">
            <span className="text-[13px] text-dim">{s.label}</span>
            <span className="font-mono text-[22px] font-medium tracking-[-0.02em]">
              <Num v={s.mean} dp={1} />
              <span className="ml-1.5 text-[13px] font-normal tracking-normal text-dim">
                ± <Num v={s.sd} dp={1} /> {s.unit}
              </span>
            </span>
            <span className="text-dim">
              {/* Oldest to newest, so it reads left to right like time. The
                  server returns newest first because every other panel wants
                  that order. */}
              <Sparkline values={[...s.values].reverse()} width={200} height={26} className="h-[26px] w-full" />
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

/* ------------------------------------------------------------ the recent -- */

function Recent({ shots }: { shots: ShotSummary[] }) {
  return (
    <Card title="Recent" right={<Link to="/shots" className="text-[13px]">All shots</Link>}>
      <ul>
        {shots.slice(0, 8).map((s) => (
          <li key={s.id} className="border-b border-line last:border-0">
            <a
              {...linkProps(`/shots/${s.id}`)}
              className="flex items-center gap-4 px-5 py-3 text-sm transition-colors hover:bg-surface-2"
            >
              <span className="w-32 shrink-0 text-dim sm:w-36">{formatWhen(s.pulled_at)}</span>
              <span className="w-14 shrink-0">
                <Num v={s.duration_s} dp={1} unit="s" />
              </span>
              <span className="hidden w-16 shrink-0 sm:block">
                <Num v={s.yield_g} dp={1} unit="g" />
              </span>
              <span className="w-[76px] shrink-0">
                <Stars n={s.rating} size={12} />
              </span>
              <span
                className={cx(
                  "min-w-0 flex-1 truncate",
                  s.notes === null ? "italic text-faint" : "text-dim",
                )}
              >
                {s.notes ?? "no notes"}
              </span>
              <span className="hidden shrink-0 text-xs text-faint md:block">{s.coffee?.name ?? ""}</span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}
