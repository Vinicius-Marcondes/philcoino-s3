import type { ReactNode } from "react";

import { cx } from "../cx";
import { useDepth } from "../depth";
import { useMachine, type Connection } from "../store/machine";
import * as I from "./Icons";

/* Amber is only for the first attempt, when we genuinely do not know yet. Once
 * an attempt has failed the machine is not answering, and saying so in red is
 * more useful than an optimistic amber that never resolves. */
const DOT: Record<Connection, string> = {
  /* The pilot lamp. It GLOWS only while frames are arriving — the one state in
   * which it is allowed to look reassuring. */
  open: "bg-ok shadow-[0_0_0_3px_var(--pc-ok-soft),0_0_8px_var(--pc-ok)]",
  connecting: "bg-warn ring-[3px] ring-warn-soft",
  retrying: "bg-bad ring-[3px] ring-bad-soft",
  offline: "bg-bad ring-[3px] ring-bad-soft",
};

/** The spinner that used to be RN's ActivityIndicator. A bordered circle with
 *  one side transparent is the whole trick; `animate-spin` does the rest. */
function Spinner() {
  return (
    <span
      role="status"
      aria-label="connecting"
      className="size-4 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-accent"
    />
  );
}

/** Header with the connection dot. It reflects REAL socket state and never goes
 *  green optimistically — a control panel that lies about being connected is
 *  worse than one that says nothing.
 *
 *  Live passes no title and gets the mark and the host; every other screen
 *  passes its name, and the host moves to the right where the dot still sits
 *  beside it. `right` is a status chip a screen may add (Live's mode), hidden
 *  while the machine is off; `trailing` is not. */
export function Header({
  title,
  right,
  trailing,
}: {
  title?: string;
  right?: ReactNode;
  /** Always shown, even with the machine off — the depth switch, which is about
   *  this screen rather than about the machine's state. */
  trailing?: ReactNode;
}) {
  const host = useMachine((s) => s.host);
  const connection = useMachine((s) => s.connection);
  const sim = useMachine((s) => s.telemetry?.sim ?? false);

  const dot = <span className={cx("size-2.5 shrink-0 rounded-full", DOT[connection])} />;
  const off = connection === "retrying" || connection === "offline";

  return (
    /* env(safe-area-inset-top) is what replaced SafeAreaView. It is added to the
     * padding rather than setting it, so the header keeps its own 12px on a
     * screen with no notch and on a desktop browser. */
    <header className="flex min-h-[52px] shrink-0 items-center gap-2.5 border-b border-line px-4 py-2 pt-[calc(0.5rem+env(safe-area-inset-top))] md:px-6">
      {title === undefined ? (
        <>
          <span className="shrink-0 text-text md:hidden">
            <I.Mark />
          </span>
          {/* The lamp: a pill holding the dot and the host, like the power
              light on the front of an amplifier. min-w-0 on both is required for
              truncate to do anything inside a flex row — without it the span
              refuses to shrink below its content. */}
          <span className="inline-flex h-8 min-w-0 items-center gap-2 rounded-full border border-line bg-card pl-2.5 pr-3">
            {dot}
            <span className="min-w-0 truncate font-mono text-[12px] text-dim">{host}</span>
          </span>
          <span className="flex-1" />
        </>
      ) : (
        <>
          <h1 className="min-w-0 flex-1 truncate text-[19px] font-semibold tracking-[-0.01em]">{title}</h1>
          {dot}
          <span className="hidden min-w-0 truncate font-mono text-[13px] text-dim sm:inline">
            {host}
          </span>
        </>
      )}
      {connection === "connecting" ? <Spinner /> : null}
      {/* A machine that is switched off is a STATE, not an error — it belongs
          in the status line, not in a banner that has to be dismissed. */}
      {off ? (
        <span className="shrink-0 rounded-full bg-bad-soft px-2.5 py-1 text-[12px] font-semibold text-bad-ink">
          machine off
        </span>
      ) : null}
      {/* A plausible 93 C that is actually a simulation is dangerous on a
          machine that heats water, so this is loud rather than subtle. Dark
          text in both themes on purpose (on-warn): it sits on amber either way. */}
      {sim ? (
        <span className="shrink-0 rounded-[6px] bg-warn px-2 py-1 font-mono text-[11px] font-semibold tracking-[0.12em] text-on-warn">
          SIMULATED
        </span>
      ) : null}
      {!off && right}
      {trailing}
    </header>
  );
}

/** A status chip for the header: a word with a dot. */
export function Chip({
  children,
  tone = "accent",
  solid,
}: {
  children: ReactNode;
  tone?: "accent" | "hot" | "bad" | "dim";
  solid?: boolean;
}) {
  return (
    <span
      className={cx(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium",
        solid
          ? tone === "bad"
            ? "bg-stop text-stop-ink"
            : "bg-accent text-accent-ink"
          : tone === "accent"
            ? "bg-accent-soft text-accent"
            : tone === "hot"
              ? "bg-hot-soft text-hot-ink"
              : tone === "bad"
                ? "bg-bad-soft text-bad-ink"
                : "bg-sunken text-dim",
      )}
    >
      {tone !== "dim" && <span className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

export function Screen({ children }: { children: ReactNode }) {
  /* min-h-0 on a flex child is what lets Body scroll instead of stretching the
   * page: without it the child's content becomes its minimum height and the
   * whole document scrolls, taking the header and the tab bar with it. */
  return <div className="flex min-h-0 flex-1 flex-col bg-bg">{children}</div>;
}

export function Body({ children, wide }: { children: ReactNode; wide?: boolean }) {
  /* Wide screens keep the one-column panels at a phone-like measure, centred:
   * a 28-field settings list stretched to 1200 px is harder to read, not
   * easier. Only Live asks for the width, for its two columns. */
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div
        className={cx(
          "mx-auto flex w-full flex-col gap-3 p-4 pb-10",
          wide === true ? "max-w-5xl" : "max-w-lg",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** The raised panel. `title` renders the mono legend at its head. */
export function Card({
  children,
  title,
  className,
  feature,
}: {
  children: ReactNode;
  title?: ReactNode;
  className?: string;
  /* A brass wash over the surface, for the one card on a screen that is the
   * point of it. At most one per screen, or it stops meaning anything. */
  feature?: boolean;
}) {
  /* A div is display:block, so the column direction and gap that RN's View gave
   * for free have to be asked for here. Same everywhere below. */
  return (
    <section
      className={cx(
        "flex flex-col gap-3 rounded-md border border-line bg-card p-4 shadow-raised",
        feature === true && "bg-[linear-gradient(var(--pc-brass-soft),var(--pc-brass-soft))]",
        className,
      )}
    >
      {title !== undefined ? <h2 className="label">{title}</h2> : null}
      {children}
    </section>
  );
}

/** A paragraph of explanation under a control. */
export function Hint({ children, tone }: { children: ReactNode; tone?: "hot" | "warn" }) {
  return (
    <p
      className={cx(
        "text-xs/[18px]",
        tone === "hot" ? "text-hot-ink" : tone === "warn" ? "text-warn-ink" : "text-dim",
      )}
    >
      {children}
    </p>
  );
}

export function Button({
  label,
  onClick,
  tone = "normal",
  disabled,
  big,
  reason,
}: {
  label: string;
  onClick: () => void;
  /* normal = the accent action; plain = outlined, for the secondary one; go and
   * danger are the shot control and Clear fault, and nothing else. */
  tone?: "normal" | "plain" | "danger" | "go";
  disabled?: boolean;
  big?: boolean;
  /* Why a disabled big button is disabled, said INSIDE it. The button keeps its
   * size and place either way: a control that disappears or moves when the
   * state changes moves the target under a thumb that is already travelling. */
  reason?: string;
}) {
  const dead = disabled === true && big === true;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "shrink-0 text-center font-semibold transition-[opacity,background-color,translate]",
        /* Was Pressable's style={({pressed}) => …}. active: is the browser's
         * equivalent and needs no state. A key that goes down a pixel, like an
         * enamel button, rather than fading. */
        "enabled:active:translate-y-px",
        big
          ? "h-16 w-full rounded-md text-[17px] tracking-[0.04em]"
          : "min-h-11 rounded-sm px-4 py-2.5 text-[15px]",
        dead
          ? "border-[1.5px] border-dashed border-line-strong bg-transparent text-[15px] font-medium tracking-normal text-dim"
          : tone === "danger"
            ? "bg-stop text-stop-ink shadow-key ring-4 ring-bad-soft"
            : tone === "go"
              ? "bg-go text-go-ink shadow-key"
              : tone === "plain"
                ? "border border-line-strong bg-card text-text hover:bg-surface-2"
                : "bg-accent text-accent-ink shadow-key hover:bg-accent-hover",
        !dead && "disabled:opacity-40",
      )}
    >
      {dead && reason !== undefined ? `${label} · ${reason}` : label}
    </button>
  );
}

/** One of several, as a track with a raised thumb. `hot` outlines the chosen
 *  option in the heat colour — Steam, so the mode reads from across a room. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  big,
}: {
  value: T | null;
  options: readonly { value: T; label: ReactNode; hot?: boolean; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  big?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cx(
        "grid shrink-0 gap-0 bg-sunken shadow-well",
        big ? "rounded-md p-1" : "rounded-sm p-[3px]",
        disabled === true && "opacity-40",
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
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
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cx(
              "inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors",
              big ? "h-[52px] rounded-sm text-[16px]" : "h-8 rounded-[7px] text-[13px]",
              on
                ? o.hot === true
                  ? "bg-card font-semibold text-hot-ink shadow-[inset_0_0_0_2px_var(--pc-hot)]"
                  : "bg-card font-semibold text-text shadow-raised"
                : "text-dim hover:text-text",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A live bar: name, reading, fill. `target` (0–100) draws a tick where the
 *  value is meant to be, so "8.6 of 9 bar" reads as a gap without arithmetic.
 *  `silent` is a transducer that is not reporting — hatched, never an empty
 *  bar, because an idle machine also reads 0 and the two must not look alike. */
export function Bar({
  label,
  value,
  pct,
  fill,
  target,
  silent,
}: {
  label: ReactNode;
  value: string;
  pct: number;
  fill: string;
  target?: number;
  silent?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex justify-between gap-3 text-[14px]">
        <span className="text-dim">{label}</span>
        <span className={cx("font-mono tabular-nums", silent === true && "text-faint")}>{value}</span>
      </div>
      {silent === true ? (
        <div className="h-2.5 rounded-full bg-[repeating-linear-gradient(135deg,var(--pc-sunken)_0_6px,var(--pc-card)_6px_10px)] shadow-well" />
      ) : (
        <div className="relative h-2.5 rounded-full bg-sunken shadow-well">
          <div
            className={cx("h-2.5 rounded-full transition-[width] duration-100", fill)}
            style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
          />
          {target !== undefined && target > 0 ? (
            <span
              className="absolute -top-[5px] h-5 w-[3px] -translate-x-1/2 rounded-full bg-text"
              style={{ left: `${Math.max(0, Math.min(100, target))}%` }}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Transient banner for a failed command. Commands are the only thing that can
 *  fail in a way the user must read — telemetry gaps show on the dot instead. */
export function ErrorBanner() {
  const err = useMachine((x) => x.lastError);
  const clear = useMachine((x) => x.clearError);
  if (!err) return null;
  return (
    <div className="mx-auto w-full max-w-lg shrink-0 px-4 pt-3">
      <button
        type="button"
        onClick={clear}
        className="flex w-full items-start gap-2.5 rounded-md bg-bad-soft p-3 text-left text-bad-ink active:opacity-75"
      >
        <span className="mt-0.5 shrink-0">
          <I.Warning />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{err}</span>
          <span className="mt-0.5 block text-[11px] opacity-80">tap to dismiss</span>
        </span>
      </button>
    </div>
  );
}

/** What the machine is doing and what to do next, as one sentence. The top of
 *  Live at Simple depth: someone who only wants a coffee reads this and nothing
 *  else. `tone` colours the sentence — heat for steam, never red. */
export function StatusLine({
  line,
  sub,
  tone,
}: {
  line: ReactNode;
  sub?: ReactNode;
  tone?: "hot";
}) {
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      <p
        className={cx(
          "text-[26px] font-semibold leading-8 tracking-[-0.015em]",
          tone === "hot" && "text-hot-ink",
        )}
      >
        {line}
      </p>
      {sub !== undefined ? <p className="text-[15px] text-dim">{sub}</p> : null}
    </div>
  );
}

/** Simple ⇄ Barista: how much of the machine Live shows (src/depth.ts). Small
 *  and in the header on purpose — there, but never louder than the machine. */
export function DepthToggle() {
  const depth = useDepth((s) => s.depth);
  const setDepth = useDepth((s) => s.setDepth);
  return (
    <div role="radiogroup" aria-label="Detail" className="inline-flex shrink-0 rounded-full bg-sunken p-[3px] shadow-well">
      {(["simple", "barista"] as const).map((d) => (
        <button
          key={d}
          type="button"
          role="radio"
          aria-checked={depth === d}
          onClick={() => setDepth(d)}
          className={cx(
            "h-[30px] rounded-full px-3 text-[13px] transition-colors",
            depth === d ? "bg-card font-semibold text-text shadow-raised" : "font-medium text-dim hover:text-text",
          )}
        >
          {d === "simple" ? "Simple" : "Barista"}
        </button>
      ))}
    </div>
  );
}
