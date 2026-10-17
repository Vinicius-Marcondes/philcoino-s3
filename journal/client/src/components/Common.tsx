/* The component recipes of the design system.
 *
 * Everything here is styled through the tokens in index.css and nothing names
 * a colour, which is what lets this file travel to app/ with the stylesheet
 * when the machine's UI is rebranded. Screens compose these; a screen that
 * reaches for a raw border-and-padding recipe of its own is usually missing one
 * of them.
 */

import {
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { create } from "zustand";

import { linkProps } from "../router.js";
import * as I from "./Icons.js";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/* ------------------------------------------------------------- surfaces -- */

/** The raised panel every section sits on. `title` renders the small mono
 *  label; `heading` a full-size one, for the panel that is the point of its
 *  page. `feature` lays a brass wash over it — for the ONE card a page is
 *  about (the dial-in loop on Home), and no more than one, or it stops
 *  meaning anything. */
export function Card({
  children,
  className,
  title,
  heading,
  right,
  feature,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  heading?: ReactNode;
  right?: ReactNode;
  feature?: boolean;
}) {
  return (
    <section
      className={cx(
        "rounded-md border border-line bg-card shadow-raised",
        feature === true && "bg-[linear-gradient(var(--pc-brass-soft),var(--pc-brass-soft))]",
        className,
      )}
    >
      {(title !== undefined || heading !== undefined) && (
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-5 py-3.5">
          {heading !== undefined ? (
            <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{heading}</h2>
          ) : (
            <h2 className="label">{title}</h2>
          )}
          {right !== undefined && <div className="ml-auto flex items-center gap-2">{right}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

/** A page's own title row. `eyebrow` is the mono line above it. */
export function PageHeader({
  title,
  eyebrow,
  count,
  children,
  description,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  count?: number;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end gap-4">
      <div className="flex min-w-0 max-w-2xl flex-col gap-1.5">
        {eyebrow !== undefined && <span className="label">{eyebrow}</span>}
        <h1 className="flex items-baseline gap-3 text-[26px] font-semibold leading-tight tracking-[-0.025em] sm:text-[28px]">
          {title}
          {count !== undefined && (
            <span className="font-mono text-sm font-normal tracking-normal text-dim">{count}</span>
          )}
        </h1>
        {description !== undefined && (
          <p className="text-sm leading-relaxed text-dim">{description}</p>
        )}
      </div>
      {children !== undefined && (
        <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- actions -- */

export type ButtonKind = "accent" | "plain" | "ghost" | "danger" | "ink";
export type ButtonSize = "sm" | "md" | "lg";

/** The class string, exported for the anchors and file labels that have to
 *  look like a button without being one — a link styled as a button keeps
 *  cmd-click, which a button that navigates does not. */
export function buttonClass(kind: ButtonKind = "plain", size: ButtonSize = "md"): string {
  return cx(
    /* A key that goes down a pixel when pressed, like an enamel button. */
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap font-medium transition-[background-color,border-color,translate] enabled:active:translate-y-px disabled:pointer-events-none disabled:opacity-40",
    size === "sm" && "h-8 rounded-sm px-3 text-[13px]",
    size === "md" && "h-[38px] rounded-sm px-4 text-sm",
    size === "lg" && "h-12 rounded-sm px-5 text-[15px]",
    kind === "accent" && "bg-accent text-accent-ink shadow-key hover:bg-accent-hover",
    kind === "ink" && "bg-text text-bg shadow-key hover:opacity-90",
    kind === "plain" && "border border-line-strong bg-card text-text hover:bg-surface-2",
    kind === "ghost" && "text-dim hover:bg-sunken hover:text-text",
    kind === "danger" && "border border-line-strong bg-card text-bad-ink hover:bg-bad-soft",
  );
}

export function Button({
  children,
  onClick,
  kind = "plain",
  size = "md",
  disabled,
  type = "button",
  className,
  title,
  ...aria
}: {
  children: ReactNode;
  onClick?: () => void;
  kind?: ButtonKind;
  size?: ButtonSize;
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  title?: string;
  "aria-label"?: string;
  "aria-pressed"?: boolean;
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={cx(buttonClass(kind, size), className)}
      {...aria}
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
    <a {...linkProps(to)} className={cx("text-accent hover:text-accent-hover", className)}>
      {children}
    </a>
  );
}

/** A keyboard hint. Purely visual — the handler lives with the screen. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cx(
        "rounded-[5px] border border-b-2 border-line-strong px-1.5 font-mono text-[10px] leading-4 text-dim",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** A pill that toggles. `swatch` is the colour token of the thing it toggles —
 *  a series or a shot — drawn as a short line, because the chart draws lines. */
export function Chip({
  on,
  onClick,
  children,
  swatch,
  dashed,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
  swatch?: string;
  dashed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors",
        on
          ? "border border-line-strong bg-card text-text"
          : "border border-dashed border-line-strong text-faint hover:text-dim",
      )}
    >
      {swatch !== undefined && (
        <span
          className="h-0.5 w-2.5 rounded-full"
          style={{
            background: `var(${swatch})`,
            opacity: on ? 1 : 0.45,
            ...(dashed === true
              ? { background: `repeating-linear-gradient(90deg, var(${swatch}) 0 3px, transparent 3px 5px)` }
              : {}),
          }}
        />
      )}
      {children}
    </button>
  );
}

/** One of several, as a track with a raised thumb. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  size = "md",
}: {
  value: T;
  onChange: (v: T) => void;
  /** `title` names an option whose label is only an icon. */
  options: readonly { value: T; label: ReactNode; title?: string }[];
  label: string;
  size?: "sm" | "md";
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex shrink-0 rounded-sm bg-sunken p-[3px] shadow-well"
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            aria-label={o.title}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cx(
              "inline-flex items-center justify-center gap-1.5 rounded-[7px] px-3 whitespace-nowrap transition-colors",
              size === "md" ? "h-8 text-[13px]" : "h-7 text-xs",
              on ? "bg-card font-medium text-text shadow-raised" : "text-dim hover:text-text",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** An overflow menu. Closes on Escape, on a click outside and on choosing. */
export function Menu({
  label,
  items,
}: {
  label: string;
  items: ({ label: ReactNode; onSelect: () => void; danger?: boolean; href?: string } | "divider")[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const row = "flex h-9 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-[13px] hover:bg-surface-2";

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(buttonClass("plain"), "w-[38px] px-0 text-dim")}
      >
        <I.More />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1.5 flex w-56 flex-col rounded-sm border border-line bg-card p-1.5 shadow-pop"
        >
          {items.map((it, i) =>
            it === "divider" ? (
              <div key={i} className="my-1 h-px bg-line" />
            ) : it.href !== undefined ? (
              <a
                key={i}
                role="menuitem"
                href={it.href}
                download
                onClick={() => setOpen(false)}
                className={cx(row, "text-text")}
              >
                {it.label}
              </a>
            ) : (
              <button
                key={i}
                role="menuitem"
                type="button"
                onClick={() => {
                  setOpen(false);
                  it.onSelect();
                }}
                className={cx(row, it.danger === true ? "text-bad-ink" : "text-text")}
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- toast -- */

interface ToastState {
  message: string | null;
  kind: "ok" | "bad";
  seq: number;
  show: (message: string, kind?: "ok" | "bad") => void;
  hide: () => void;
}

const useToast = create<ToastState>((set) => ({
  message: null,
  kind: "ok",
  seq: 0,
  show: (message, kind = "ok") => set((s) => ({ message, kind, seq: s.seq + 1 })),
  hide: () => set({ message: null }),
}));

/** Says that something worked, without a modal in the way. Replaced the
 *  `alert()` that "save to recipe library" used to raise — a dialog the
 *  operator had to dismiss to be told nothing had gone wrong. */
export const toast = (message: string, kind: "ok" | "bad" = "ok") =>
  useToast.getState().show(message, kind);

export function Toaster() {
  const { message, kind, seq, hide } = useToast();
  useEffect(() => {
    if (message === null) return;
    const t = setTimeout(hide, 3500);
    return () => clearTimeout(t);
  }, [message, seq, hide]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 sm:bottom-6"
    >
      {message !== null && (
        <div className="pointer-events-auto flex max-w-md items-center gap-3 rounded-sm bg-text py-3 pl-4 pr-3 text-[13px] text-bg shadow-pop">
          <span className={kind === "ok" ? "text-ok" : "text-bad"}>
            {kind === "ok" ? <I.Check /> : <I.CircleX />}
          </span>
          <span className="flex-1">{message}</span>
          <button type="button" aria-label="Dismiss" onClick={hide} className="opacity-60 hover:opacity-100">
            <I.Close size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- fields -- */

export const INPUT =
  "w-full rounded-sm border border-line-strong bg-card px-3 text-sm text-text shadow-well transition-[border-color,box-shadow] outline-none focus:border-accent focus:shadow-[0_0_0_3px_var(--pc-accent-soft)]";

/** A label over a control. The label is the mono legend, so a form reads like
 *  the faceplate of the thing it describes. */
export function Field({
  label,
  children,
  hint,
  className,
  tone,
}: {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  className?: string;
  tone?: "warn";
}) {
  return (
    <label className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <span className={cx("label", tone === "warn" && "text-warn-ink")}>{label}</span>
      {children}
      {hint !== undefined && <span className="text-xs text-dim">{hint}</span>}
    </label>
  );
}

export function TextInput({
  className,
  unit,
  mono,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { unit?: string; mono?: boolean }) {
  if (unit === undefined) {
    return <input {...rest} className={cx(INPUT, "h-10", mono === true && "font-mono", className)} />;
  }
  /* A unit sits inside the box, to the right, so "18.0 g" reads as one value
   * rather than a number with a caption somewhere above it. */
  return (
    <span className="relative flex">
      <input {...rest} className={cx(INPUT, "h-10 pr-9", mono === true && "font-mono", className)} />
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center font-mono text-xs text-faint">
        {unit}
      </span>
    </span>
  );
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className="relative flex min-w-0">
      <select {...rest} className={cx(INPUT, "h-10 appearance-none pr-9", className)}>
        {children}
      </select>
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-dim">
        <I.ChevronDown size={14} />
      </span>
    </span>
  );
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea {...rest} className={cx(INPUT, "resize-y px-3.5 py-3 leading-relaxed", className)} />
  );
}

/** A search box with a leading glass and an optional shortcut hint. */
export function SearchInput({
  value,
  onChange,
  placeholder,
  shortcut,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  shortcut?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-sm border border-line bg-surface-2 px-3 text-faint focus-within:border-accent">
      <I.Search size={15} />
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm text-text outline-none"
      />
      {shortcut !== undefined && value === "" && <Kbd className="hidden sm:inline">{shortcut}</Kbd>}
    </label>
  );
}

/* ------------------------------------------------------------- figures -- */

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
    return <span className="text-faint">—</span>;
  }
  return (
    <span className="font-mono tnum">
      {v.toFixed(dp)}
      {unit !== undefined && <span className="text-faint">{unit}</span>}
    </span>
  );
}

/** A row of headline figures in one hairline box — the instrument's readout. */
export function Readout({
  items,
  size = "md",
  className,
}: {
  items: { label: string; v: number | null | undefined; dp: number; unit: string }[];
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <dl
      className={cx("grid overflow-hidden rounded-sm border border-line", className)}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((it, i) => (
        <div key={it.label} className={cx("px-3.5 py-2.5", i > 0 && "border-l border-line")}>
          <dt className="label text-[10px]">{it.label}</dt>
          <dd className={cx("font-mono font-medium tracking-[-0.02em]", size === "md" ? "text-[22px]" : "text-lg")}>
            {it.v === null || it.v === undefined || !Number.isFinite(it.v) ? (
              <span className="text-faint">—</span>
            ) : (
              <>
                {it.v.toFixed(it.dp)}
                <span className="ml-0.5 text-xs font-normal tracking-normal text-dim">{it.unit}</span>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A figure in a definition list: name left, value right, hairline under. */
export function FigureRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-0">
      <dt className="text-[13px] text-dim">{label}</dt>
      <dd className="text-right font-mono text-[13px]">{children}</dd>
    </div>
  );
}

export function Stars({ n, size = 13 }: { n: number | null; size?: number }) {
  if (n === null) return <span className="text-faint">—</span>;
  return (
    <span className="inline-flex items-center gap-px" title={`${n} of 5`} aria-label={`${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className={i <= n ? "text-brass" : "text-line-strong"}>
          <I.Star size={size} filled={i <= n} />
        </span>
      ))}
    </span>
  );
}

/** Five stars to set a rating. Clicking the current one clears it. */
export function StarInput({
  value,
  onChange,
  size = 24,
}: {
  value: string;
  onChange: (v: string) => void;
  size?: number;
}) {
  const n = Number(value);
  return (
    <div className="flex items-center" role="group" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((i) => (
        <button
          key={i}
          type="button"
          aria-label={`${i} star${i === 1 ? "" : "s"}`}
          aria-pressed={n === i}
          onClick={() => onChange(value === String(i) ? "" : String(i))}
          className={cx(
            "flex items-center justify-center transition-colors",
            i <= n ? "text-brass" : "text-line-strong hover:text-dim",
          )}
          style={{ width: size + 12, height: size + 12 }}
        >
          <I.Star size={size} filled={i <= n} />
        </button>
      ))}
    </div>
  );
}

/** A 1–5 tasting scale. The chosen step is solid ink, the rest outlined. */
export function Scale({
  label,
  value,
  onChange,
  tall,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  tall?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-3">
      <span id={id} className="text-[13px] text-dim">
        {label}
      </span>
      <div role="group" aria-labelledby={id} className="grid grid-cols-5 gap-1">
        {[1, 2, 3, 4, 5].map((n) => {
          const on = value === String(n);
          return (
            <button
              key={n}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? "" : String(n))}
              className={cx(
                "rounded-[6px] font-mono text-xs transition-colors",
                tall === true ? "h-9" : "h-7",
                on ? "bg-text text-card" : "border border-line bg-card text-dim hover:border-dim",
              )}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- states -- */

export function Spinner({ label = "loading" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2.5 p-10 text-sm text-dim" role="status">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
      {label}…
    </div>
  );
}

/** Placeholder rows while a list loads, so the page does not jump when it
 *  arrives. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex animate-pulse items-center gap-4 px-5 py-4">
          <span className="h-2.5 w-14 rounded bg-sunken" />
          <span className="h-2.5 w-16 rounded bg-sunken" />
          <span className="h-2.5 w-16 rounded bg-sunken" />
          <span className="h-2.5 flex-1 rounded bg-sunken" />
        </div>
      ))}
    </div>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-4 px-6 py-12 text-center text-sm text-dim">
      <div className="max-w-md leading-relaxed">{children}</div>
      {action}
    </div>
  );
}

/** A sentence that needs reading. `info` is a statement, `warn` a doubt about
 *  the data, `bad` something that failed. */
/** A message in the flow of a page. `tip` is the brass one — the coach that
 *  teaches coffee ("sour and fast? grind finer"), never system state. */
export function Callout({
  kind = "info",
  children,
}: {
  kind?: "info" | "warn" | "bad" | "tip";
  children: ReactNode;
}) {
  return (
    <div
      className={cx(
        "flex gap-2.5 rounded-sm px-3.5 py-3 text-[13px] leading-relaxed",
        kind === "info" && "border border-line bg-surface-2 text-dim",
        kind === "warn" && "bg-warn-soft text-warn-ink",
        kind === "bad" && "bg-bad-soft text-bad-ink",
        kind === "tip" && "bg-brass-soft text-text",
      )}
    >
      <span className={cx("mt-0.5 shrink-0", kind === "tip" && "text-brass-ink")}>
        {kind === "info" ? <I.Info /> : kind === "warn" ? <I.Warning /> : kind === "tip" ? <I.Bulb /> : <I.CircleX />}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <Callout kind="bad">{children}</Callout>;
}

/** How a shot ended, as a word with a dot. `target` is the good one; the rest
 *  are all "something cut this short" and read as warnings. */
export function EndBadge({ ended }: { ended: string | null }) {
  if (ended === null) return null;
  const good = ended === "target" || ended === "recipe_complete";
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-[6px] px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
        good ? "bg-ok-soft text-ok-ink" : "bg-warn-soft text-warn-ink",
      )}
    >
      <span className={cx("h-[5px] w-[5px] rounded-full", good ? "bg-ok" : "bg-warn")} />
      {ended.replace(/_/g, " ")}
    </span>
  );
}

/** A small dashed tag for facts about the file rather than the coffee. */
export function Tag({ children, tone }: { children: ReactNode; tone?: "warn" }) {
  return (
    <span
      className={cx(
        "rounded-[6px] border border-dashed px-1.5 py-px font-mono text-[10px] uppercase tracking-[0.06em] whitespace-nowrap",
        tone === "warn" ? "border-warn text-warn-ink" : "border-line-strong text-dim",
      )}
    >
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- dates -- */

export function formatWhen(iso: string | null): string {
  if (iso === null) return "no date";
  const d = new Date(iso);
  const day = relativeDay(d);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (day !== null) return `${day}, ${time}`;
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDay(iso: string | null): string {
  if (iso === null) return "No date";
  const d = new Date(iso);
  return (
    relativeDay(d) ??
    d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })
  );
}

export function formatTime(iso: string | null): string {
  if (iso === null) return "—";
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function relativeDay(d: Date): string | null {
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return null;
}
