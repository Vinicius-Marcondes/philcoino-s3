import type { ReactNode } from "react";

import { cx } from "../cx";
import { useMachine, type Connection } from "../store/machine";

/* Amber is only for the first attempt, when we genuinely do not know yet. Once
 * an attempt has failed the machine is not answering, and saying so in red is
 * more useful than an optimistic amber that never resolves. */
const DOT: Record<Connection, string> = {
  open: "bg-ok",
  connecting: "bg-warn",
  retrying: "bg-bad",
  offline: "bg-bad",
};

/** The spinner that used to be RN's ActivityIndicator. A bordered circle with
 *  one side transparent is the whole trick; `animate-spin` does the rest. */
function Spinner() {
  return (
    <span
      role="status"
      aria-label="connecting"
      className="size-4 shrink-0 animate-spin rounded-full border-2 border-dim border-t-transparent"
    />
  );
}

/** Header with the connection dot. It reflects REAL socket state and never goes
 *  green optimistically — a control panel that lies about being connected is
 *  worse than one that says nothing. */
export function Header({ title }: { title?: string }) {
  const host = useMachine((s) => s.host);
  const connection = useMachine((s) => s.connection);
  const sim = useMachine((s) => s.telemetry?.sim ?? false);

  return (
    /* env(safe-area-inset-top) is what replaced SafeAreaView. It is added to the
     * padding rather than setting it, so the header keeps its own 12px on a
     * screen with no notch and on a desktop browser. */
    <header className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
      <span className={cx("size-2.5 shrink-0 rounded-full", DOT[connection])} />
      {/* min-w-0 is required for truncate to do anything inside a flex row —
          without it the span refuses to shrink below its content. */}
      <span className="min-w-0 flex-1 truncate text-[15px] tabular-nums">{title ?? host}</span>
      {connection === "connecting" ? <Spinner /> : null}
      {/* A machine that is switched off is a STATE, not an error — it belongs
          in the status line, not in a banner that has to be dismissed. */}
      {connection === "retrying" || connection === "offline" ? (
        <span className="shrink-0 text-[13px] font-semibold text-bad">machine off</span>
      ) : null}
      {/* A plausible 93 C that is actually a simulation is dangerous on a
          machine that heats water, so this is loud rather than subtle. */}
      {sim ? (
        <span className="shrink-0 rounded bg-warn px-2 py-[3px] text-[11px] font-bold text-black">
          SIMULATED
        </span>
      ) : null}
    </header>
  );
}

export function Screen({ children }: { children: ReactNode }) {
  /* min-h-0 on a flex child is what lets Body scroll instead of stretching the
   * page: without it the child's content becomes its minimum height and the
   * whole document scrolls, taking the header and the tab bar with it. */
  return <div className="flex min-h-0 flex-1 flex-col bg-bg">{children}</div>;
}

export function Body({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4 pb-10">
      {children}
    </div>
  );
}

export function Card({ children }: { children: ReactNode }) {
  /* A div is display:block, so the column direction and gap that RN's View gave
   * for free have to be asked for here. Same everywhere below. */
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-card p-3.5">
      {children}
    </div>
  );
}

export function Button({
  label,
  onClick,
  tone = "normal",
  disabled,
  big,
}: {
  label: string;
  onClick: () => void;
  tone?: "normal" | "danger" | "go";
  disabled?: boolean;
  big?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "shrink-0 text-center font-semibold text-white transition-opacity",
        /* Was Pressable's style={({pressed}) => …}. active: is the browser's
         * equivalent and needs no state. */
        "active:opacity-75 disabled:opacity-35",
        big ? "rounded-2xl py-[26px] text-[26px] font-bold tracking-wide" : "rounded-[10px] px-4 py-3 text-base",
        tone === "danger" ? "bg-bad" : tone === "go" ? "bg-ok" : "bg-accent",
      )}
    >
      {label}
    </button>
  );
}

/** Transient banner for a failed command. Commands are the only thing that can
 *  fail in a way the user must read — telemetry gaps show on the dot instead. */
export function ErrorBanner() {
  const err = useMachine((x) => x.lastError);
  const clear = useMachine((x) => x.clearError);
  if (!err) return null;
  return (
    <button
      type="button"
      onClick={clear}
      className="mx-4 shrink-0 rounded-[10px] bg-bad p-3 text-left text-white active:opacity-75"
    >
      <span className="block text-sm font-semibold">{err}</span>
      <span className="mt-0.5 block text-[11px] opacity-80">tap to dismiss</span>
    </button>
  );
}
