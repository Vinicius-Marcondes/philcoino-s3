/* Twelve lines of router, following the precedent in app/src/App.tsx.
 *
 * That one is ~25 lines over pushState for three flat routes, on the grounds
 * that three routes with no parameters do not justify a dependency. This has
 * six routes and one parameter, which is still a long way short of one — the
 * whole matcher is a switch over the first path segment.
 */

import { useEffect, useState } from "react";

import { stripBase, withBase } from "./base.js";

export interface Route {
  path: string;
  /** Everything after the first segment: `/shots/abc` gives ["shots","abc"]. */
  segments: string[];
  query: URLSearchParams;
}

/* Routes are written without the base; it is stripped on the way in and added
 * on the way out, and nothing past this file ever sees it. */
function current(): Route {
  const path = stripBase(window.location.pathname);
  return {
    path,
    segments: path.split("/").filter((s) => s !== ""),
    query: new URLSearchParams(window.location.search),
  };
}

const listeners = new Set<() => void>();

export function navigate(to: string, replace = false): void {
  const href = withBase(to);
  if (href === window.location.pathname + window.location.search) return;
  window.history[replace ? "replaceState" : "pushState"]({}, "", href);
  for (const l of listeners) l();
}

export function useRoute(): Route {
  const [route, setRoute] = useState(current);
  useEffect(() => {
    const update = () => setRoute(current());
    listeners.add(update);
    /* popstate for the back button; the listener set for our own navigate(),
     * which does not fire it. */
    window.addEventListener("popstate", update);
    return () => {
      listeners.delete(update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return route;
}

/** An anchor that navigates without a reload, and still behaves like a link:
 *  cmd-click, middle-click and "open in new tab" all keep working because the
 *  href is real and only a plain left click is intercepted. */
export function linkProps(to: string): {
  href: string;
  onClick: (e: React.MouseEvent) => void;
} {
  return {
    href: withBase(to),
    onClick: (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to);
    },
  };
}
