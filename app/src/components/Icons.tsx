/* The icon set, drawn inline — the journal's (journal/client/src/components/
 * Icons.tsx), cut to what this panel uses. Stroked glyphs on a 24-unit grid,
 * coloured by `currentColor` so none of them names a colour. Not a dependency:
 * an icon package is hundreds of glyphs to ship into a 2 MB partition for the
 * dozen used here. */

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

/** The mark: an espresso cup on its saucer with two wisps of steam. The steam
 *  is brass — identity, not an action, so it no longer borrows the accent;
 *  everything else is the text colour. Drawn heavier than
 *  the journal's large sign-in version so it still reads at 22 px. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth={3.25} strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 21h24v6c0 6.6-5.4 12-12 12S9 33.6 9 27z" />
        <path d="M33 23.5h2.5a4.5 4.5 0 0 1 0 9H32" />
        <path d="M5 43h32" />
      </g>
      <path
        d="M16.5 6c-2.2 2.8 2.2 5 0 9M24.5 6c-2.2 2.8 2.2 5 0 9"
        className="text-brass"
        stroke="currentColor"
        strokeWidth={3.25}
        strokeLinecap="round"
      />
    </svg>
  );
}

/* The four tabs. */
export const Live = (p: P) => (
  <Svg {...p}>
    <path d="M3 12h4l2-6 4 12 2-6h6" />
  </Svg>
);
export const Profile = (p: P) => (
  <Svg {...p}>
    <path d="M3 18l5-7 4 4 4-8 5 11" />
  </Svg>
);
export const Scale = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="14" width="18" height="6" rx="2" />
    <path d="M7 14v-2a5 5 0 0 1 10 0v2" />
  </Svg>
);
export const Sliders = (p: P) => (
  <Svg {...p}>
    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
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
export const Warning = (p: P) => (
  <Svg {...p}>
    <path d="M12 4l9 16H3z" />
    <path d="M12 10v4M12 17h.01" />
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
