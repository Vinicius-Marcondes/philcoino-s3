/* The icon set, drawn inline.
 *
 * A dozen stroked glyphs on a 24-unit grid, coloured by `currentColor` so the
 * palette rule holds without any of them naming a colour. Not a dependency: an
 * icon package is hundreds of glyphs to tree-shake for the twelve used here,
 * and the same file will move into app/ with the rest of the system.
 */

import type { ReactNode, SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: P & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** The mark: an espresso cup on its saucer, with two wisps of steam. The steam
 *  carries brass — the one coloured stroke, identity rather than an action, as
 *  the needle was in the gauge this replaced — and everything else is the text
 *  colour. `detailed` is the
 *  large sign-in version with finer strokes; the default is drawn heavier so it
 *  still reads at 22 px in the header. */
export function Mark({ size = 22, detailed = false }: { size?: number; detailed?: boolean }) {
  const w = detailed ? 2 : 3.25;
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round">
        {/* The cup: straight sides into a rounded base. */}
        <path d="M9 21h24v6c0 6.6-5.4 12-12 12S9 33.6 9 27z" />
        {/* The handle. */}
        <path d="M33 23.5h2.5a4.5 4.5 0 0 1 0 9H32" />
        {/* The saucer. */}
        <path d="M5 43h32" />
      </g>
      <path
        d={detailed ? "M16.5 7c-2 2.5 2 4.5 0 7.5M24.5 5c-2 2.5 2 4.5 0 7.5" : "M16.5 6c-2.2 2.8 2.2 5 0 9M24.5 6c-2.2 2.8 2.2 5 0 9"}
        className="text-brass"
        stroke="currentColor"
        strokeWidth={w}
        strokeLinecap="round"
      />
    </svg>
  );
}

export const Upload = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
  </Svg>
);
export const Download = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
  </Svg>
);
export const External = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M7 17L17 7M9 7h8v8" />
  </Svg>
);
export const User = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
  </Svg>
);
export const Search = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </Svg>
);
export const ChevronLeft = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M15 6l-6 6 6 6" />
  </Svg>
);
export const ChevronRight = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M9 6l6 6-6 6" />
  </Svg>
);
export const ChevronDown = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M6 9l6 6 6-6" />
  </Svg>
);
export const Close = (p: P) => (
  <Svg {...p} strokeWidth={2.5}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const Plus = (p: P) => (
  <Svg {...p} strokeWidth={2}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const Check = (p: P) => (
  <Svg {...p} strokeWidth={2.5}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);
export const Minus = (p: P) => (
  <Svg {...p} strokeWidth={2.5}>
    <path d="M6 12h12" />
  </Svg>
);
export const Info = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </Svg>
);
export const Warning = (p: P) => (
  <Svg {...p}>
    <path d="M12 4l9 16H3z" />
    <path d="M12 10v4M12 17h.01" />
  </Svg>
);
export const CircleX = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M15 9l-6 6M9 9l6 6" />
  </Svg>
);
export const Bulb = (p: P) => (
  <Svg {...p}>
    <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z" />
  </Svg>
);
export const More = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
);
export const Home = (p: P) => (
  <Svg {...p}>
    <path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z" />
  </Svg>
);
export const List = (p: P) => (
  <Svg {...p}>
    <path d="M4 6h16M4 12h16M4 18h10" />
  </Svg>
);
export const Bean = (p: P) => (
  <Svg {...p}>
    <ellipse cx="12" cy="12" rx="6" ry="9" transform="rotate(30 12 12)" />
    <path d="M9 5.5c3 3 3 10 6 13" />
  </Svg>
);
export const Profile = (p: P) => (
  <Svg {...p}>
    <path d="M3 18l5-7 4 4 4-8 5 11" />
  </Svg>
);
export const File = (p: P) => (
  <Svg {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5M12 18v-6M9 15l3-3 3 3" />
  </Svg>
);

const STAR = "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z";

export function Star({ size = 16, filled }: { size?: number; filled: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.5}
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={STAR} />
    </svg>
  );
}

export const Sun = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
);
export const Moon = (p: P) => (
  <Svg {...p}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Svg>
);
export const Monitor = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </Svg>
);
