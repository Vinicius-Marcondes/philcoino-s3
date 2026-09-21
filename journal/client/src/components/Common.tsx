import type { ReactNode } from "react";
import { linkProps } from "../router.js";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function Card({
  children,
  className,
  title,
  right,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <section
      className={cx("rounded-xl border border-line bg-card", className)}
    >
      {title !== undefined && (
        <header className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-dim">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Button({
  children,
  onClick,
  kind = "plain",
  disabled,
  type = "button",
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "plain" | "accent" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-40",
        kind === "plain" && "border border-line bg-card hover:border-dim",
        kind === "accent" && "bg-accent text-white hover:opacity-90",
        kind === "danger" && "border border-line text-bad hover:border-bad",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Link({
  to,
  children,
  className,
}: {
  to: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a {...linkProps(to)} className={cx("hover:text-accent", className)}>
      {children}
    </a>
  );
}

/** A figure and its name. `dim` for the ones that are context rather than the
 *  point — a stat row where everything shouts says nothing. */
export function Stat({
  label,
  value,
  unit,
  dim,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  dim?: boolean;
}) {
  return (
    <div>
      <div className="text-[11px] uppercase tracking-wider text-dim">{label}</div>
      <div className={cx("tnum text-xl font-semibold", dim === true && "text-dim")}>
        {value}
        {unit !== undefined && <span className="ml-0.5 text-sm font-normal text-dim">{unit}</span>}
      </div>
    </div>
  );
}

/** Never renders a bare "null" or a made-up zero.
 *
 * The null rule from the parser, carried all the way to the screen: a missing
 * reading shows as an em dash, because a transducer that was not reporting and
 * a genuine 0 bar must not look the same. */
export function Num({
  v,
  dp = 1,
  unit,
}: {
  v: number | null | undefined;
  dp?: number;
  unit?: string;
}) {
  if (v === null || v === undefined || !Number.isFinite(v)) {
    return <span className="text-dim">—</span>;
  }
  return (
    <span className="tnum">
      {v.toFixed(dp)}
      {unit !== undefined && <span className="text-dim">{unit}</span>}
    </span>
  );
}

export function Stars({ n, className }: { n: number | null; className?: string }) {
  if (n === null) return <span className="text-dim">—</span>;
  return (
    <span className={cx("text-warn", className)} title={`${n} of 5`}>
      {"★".repeat(n)}
      <span className="text-line">{"★".repeat(5 - n)}</span>
    </span>
  );
}

export function Spinner({ label = "loading" }: { label?: string }) {
  return <div className="p-8 text-center text-sm text-dim">{label}…</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="p-8 text-center text-sm text-dim">{children}</div>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-bad/40 bg-bad/5 px-3 py-2 text-sm text-bad">
      {children}
    </div>
  );
}

/** How a shot ended, as a word with a colour. `target` is the good one; the
 *  rest are all "something cut this short" and read as warnings. */
export function EndBadge({ ended }: { ended: string | null }) {
  if (ended === null) return null;
  const good = ended === "target" || ended === "recipe_complete";
  return (
    <span
      className={cx(
        "rounded px-1.5 py-0.5 text-[11px] font-medium",
        good ? "bg-ok/10 text-ok" : "bg-warn/10 text-warn",
      )}
    >
      {ended.replace(/_/g, " ")}
    </span>
  );
}

export function formatWhen(iso: string | null): string {
  if (iso === null) return "no date";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDay(iso: string | null): string {
  if (iso === null) return "no date";
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}
