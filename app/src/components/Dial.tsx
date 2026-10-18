import type { ReactNode } from "react";

import { cx } from "../cx";

/* The glance readout's plate: a VU-meter arc behind the hero figure.
 *
 * The geometry is the design system's (Philcoino.dial() in its bundle.js): a
 * 150° arc from 165° to 15°, radius 136 about (160, 168) in a 320 × 176 box,
 * ticks outside it, the needle in brass and the setpoint as a small triangle
 * beyond the ticks. Every colour is a class — stroke-* / fill-* over the tokens
 * in index.css — so this file names no colour, per app/AGENTS.md.
 *
 * An optional INNER arc carries a second gauge — pressure, on Live — on a
 * thinner track inside the first, in the shot graph's pressure colour so the
 * two read as the same quantity. Same sweep, its own scale.
 *
 * It decorates a number; it never replaces one. The figure laid over it is the
 * reading, and a null value draws no fill and no needle rather than parking the
 * needle at the bottom of the scale, which would read as "cold" when the truth
 * is "unknown". */

const CX = 160;
const CY = 168;
const R = 136;
const A0 = 165;
const A1 = 15;

function pt(deg: number, r: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY - r * Math.sin(a)];
}

function angle(v: number, min: number, max: number): number {
  const t = Math.max(0, Math.min(1, (v - min) / (max - min)));
  return A0 - t * (A0 - A1);
}

function arc(d0: number, d1: number, r: number): string {
  const [x0, y0] = pt(d0, r);
  const [x1, y1] = pt(d1, r);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r} ${r} 0 ${d0 - d1 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

const f = (n: number) => n.toFixed(1);

export function Dial({
  value,
  min,
  max,
  setpoint,
  step = 5,
  major = 4,
  hot,
  inner,
  label,
  children,
}: {
  value: number | null | undefined;
  min: number;
  max: number;
  setpoint?: number | null;
  step?: number;
  /** Every Nth tick is a major one. */
  major?: number;
  /** Steam: the fill is heat-coloured, never red. */
  hot?: boolean;
  /** A second, thinner gauge inside the first. `value` null draws the track
   *  alone — unknown, never zero. */
  inner?: { value: number | null; max: number; target?: number | null };
  /** Accessible reading, e.g. "Brew temperature 93.0 °C, setpoint 93". */
  label: string;
  /** The figure itself, laid over the arc's hollow. */
  children: ReactNode;
}) {
  const known = typeof value === "number" && Number.isFinite(value);
  const ticks: ReactNode[] = [];
  for (let v = min, i = 0; v <= max + 1e-9; v += step, i++) {
    const d = angle(v, min, max);
    const isMajor = i % major === 0;
    const [ax, ay] = pt(d, R + 14);
    const [bx, by] = pt(d, R + (isMajor ? 26 : 20));
    ticks.push(
      <line
        key={i}
        x1={f(ax)}
        y1={f(ay)}
        x2={f(bx)}
        y2={f(by)}
        strokeLinecap="round"
        className={isMajor ? "stroke-dim stroke-2" : "stroke-line-strong stroke-[1.5]"}
      />,
    );
  }

  let set: ReactNode = null;
  if (typeof setpoint === "number" && setpoint > 0) {
    const d = angle(setpoint, min, max);
    const [tx, ty] = pt(d, R + 13);
    const [lx, ly] = pt(d + 3.2, R + 27);
    const [rx, ry] = pt(d - 3.2, R + 27);
    set = <path d={`M${f(tx)} ${f(ty)}L${f(lx)} ${f(ly)}L${f(rx)} ${f(ry)}z`} className="fill-text" />;
  }

  let fill: ReactNode = null;
  let needle: ReactNode = null;
  if (known) {
    const d = angle(value, min, max);
    fill = (
      <path
        d={arc(A0, d, R)}
        fill="none"
        strokeWidth={14}
        strokeLinecap="round"
        className={hot === true ? "stroke-hot" : "stroke-accent"}
      />
    );
    const [n0x, n0y] = pt(d, R - 22);
    const [n1x, n1y] = pt(d, R + 9);
    needle = (
      <line x1={f(n0x)} y1={f(n0y)} x2={f(n1x)} y2={f(n1y)} strokeWidth={3} strokeLinecap="round" className="stroke-brass" />
    );
  }

  let innerArc: ReactNode = null;
  if (inner !== undefined) {
    const IR = R - 30;
    const known = typeof inner.value === "number" && Number.isFinite(inner.value) && inner.value > 0.05;
    const d = known ? angle(inner.value as number, 0, inner.max) : A0;
    let mark: ReactNode = null;
    if (typeof inner.target === "number" && inner.target > 0) {
      const td = angle(inner.target, 0, inner.max);
      const [ax, ay] = pt(td, IR - 7);
      const [bx, by] = pt(td, IR + 7);
      mark = <line x1={f(ax)} y1={f(ay)} x2={f(bx)} y2={f(by)} strokeWidth={2.5} strokeLinecap="round" className="stroke-text" />;
    }
    innerArc = (
      <>
        <path d={arc(A0, A1, IR)} fill="none" strokeWidth={4} strokeLinecap="round" className="stroke-sunken" />
        {known ? (
          <path
            d={arc(A0, d, IR)}
            fill="none"
            strokeWidth={4}
            strokeLinecap="round"
            className="stroke-[var(--pc-chart-pressure)]"
          />
        ) : null}
        {mark}
      </>
    );
  }

  return (
    <div className="relative mx-auto w-full max-w-[320px]">
      <svg viewBox="0 0 320 176" role="img" aria-label={label} className="block w-full overflow-visible">
        <path d={arc(A0, A1, R)} fill="none" strokeWidth={14} strokeLinecap="round" className="stroke-sunken" />
        {fill}
        {innerArc}
        {ticks}
        {set}
        {needle}
      </svg>
      {/* Sits in the arc's hollow, its baseline near the arc's centre. */}
      <div className="absolute inset-x-0 bottom-[2%] flex justify-center" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

/** The hero figure the dial frames: mono 72/300, unit in the dim sans. */
export function HeroFigure({ value, unit, hot }: { value: string; unit: string; hot?: boolean }) {
  return (
    <span
      className={cx(
        "font-mono text-[64px] font-light leading-none tracking-[-0.04em] tabular-nums sm:text-[72px]",
        hot === true && "text-hot-ink",
      )}
    >
      {value}
      <span className="ml-1 font-sans text-2xl tracking-normal text-dim">{unit}</span>
    </span>
  );
}
