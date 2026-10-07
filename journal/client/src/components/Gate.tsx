import type { ReactNode } from "react";

import * as I from "./Icons.js";
import { ThemeSwitch } from "./ThemeSwitch.js";

/* Injected by vite.config.ts; App.tsx declares the same constant. */
declare const __JOURNAL_VERSION__: string;
const JOURNAL_VERSION = __JOURNAL_VERSION__;

/** The signed-out page, and the frame Reset shares: the mark over a dial of
 *  hairlines, one card in the middle. */
export function Gate({ subtitle, children }: { subtitle: ReactNode; children: ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 py-12">
      <svg
        viewBox="0 0 800 800"
        className="pointer-events-none absolute left-1/2 top-1/2 h-[900px] w-[900px] -translate-x-1/2 -translate-y-1/2 text-line"
        aria-hidden="true"
      >
        <circle cx="400" cy="400" r="380" fill="none" stroke="currentColor" />
        <circle cx="400" cy="400" r="300" fill="none" stroke="currentColor" strokeDasharray="2 10" />
        <path
          d="M400 20v24M780 400h-24M44 400H20M668.7 131.3l-17 17M131.3 131.3l17 17M668.7 668.7l-17-17M131.3 668.7l17-17"
          className="text-line-strong"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
      <div className="absolute right-4 top-4">
        <ThemeSwitch compact />
      </div>
      <div className="relative flex w-full max-w-[380px] flex-col gap-7">
        <div className="flex flex-col items-center gap-3.5 text-center">
          <I.Mark size={44} detailed />
          <div>
            <div className="text-[26px] font-semibold tracking-[-0.025em]">philcoino journal</div>
            <div className="mt-1.5 text-sm text-dim">{subtitle}</div>
          </div>
        </div>
        <div className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-6 shadow-pop">
          {children}
        </div>
        <div className="text-center font-mono text-[11px] text-faint">journal {JOURNAL_VERSION}</div>
      </div>
    </div>
  );
}

