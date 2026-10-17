import { useCallback, useEffect, useState } from "react";

import * as I from "./components/Icons";
import { cx } from "./cx";
import { Recipes } from "./screens/Recipes";
import { Live } from "./screens/Live";
import { Scale } from "./screens/Scale";
import { Settings } from "./screens/Settings";
import { useMachine } from "./store/machine";

const TABS = [
  { path: "/", label: "Live", icon: I.Live },
  { path: "/recipes", label: "Recipes", icon: I.Profile },
  { path: "/scale", label: "Scale", icon: I.Scale },
  { path: "/settings", label: "Settings", icon: I.Sliders },
] as const;

/* Four flat routes, no parameters, no nesting — so this is the whole router.
 *
 * A router dependency would be carrying a matcher, a param parser and a
 * transition system for a tab bar with four buttons. The server half already
 * exists: web_ui.c rewrites any unmatched non-/api/ path to index.html, so a
 * deep link or a reload on /settings arrives here with the path intact. */
function useRoute() {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    /* Back and forward. The browser has already changed the URL by the time
     * this fires, so read it rather than tracking a stack. */
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((to: string) => {
    if (to === window.location.pathname) return;
    window.history.pushState(null, "", to);
    setPath(to);
  }, []);

  return [path, navigate] as const;
}

export function App() {
  const [path, navigate] = useRoute();
  const connect = useMachine((s) => s.connect);
  const disconnect = useMachine((s) => s.disconnect);

  /* The saved host is read synchronously when the store is created, so there is
   * nothing to await before connecting — this used to sequence hydrate() first
   * to keep the first attempt from going to the wrong host. */
  useEffect(() => {
    connect();
    return disconnect;
  }, [connect, disconnect]);

  /* An unknown path falls through to Live rather than rendering a 404. The
   * firmware served this page for whatever was typed, and a control panel that
   * shows the machine is more useful than one that shows an error about a URL. */
  const screen = path === "/recipes" ? <Recipes /> : path === "/settings" ? <Settings /> : path === "/scale" ? <Scale /> : <Live />;
  const active = TABS.some((tt) => tt.path === path) ? path : "/";

  return (
    /* h-dvh (not h-screen) because mobile Safari's toolbars change the viewport
     * and dvh is the one that tracks it. The column is full width; each screen
     * centres its own content (Body), so Live can take two columns on a laptop
     * while the one-column screens keep a phone-like measure. */
    <div className="flex h-dvh flex-col bg-bg">
      {screen}
      {/* One tab bar. On a phone it sits at the bottom where a thumb is; from
          md up `order-first` lifts the same element into a top bar with the
          mark, the way the journal's header reads on a laptop. */}
      <nav
        aria-label="Primary"
        className={cx(
          "flex shrink-0 border-t border-line bg-card pb-[env(safe-area-inset-bottom)]",
          "md:order-first md:items-center md:gap-1 md:border-t-0 md:border-b md:px-6 md:pb-0",
        )}
      >
        <span className="mr-5 hidden items-center gap-2.5 text-text md:flex">
          <I.Mark />
          <span className="inline-flex items-baseline gap-1">
            <span className="text-[15px] font-semibold leading-none tracking-[-0.02em]">philcoino</span>
            <span className="label text-[12px] leading-none text-brass-ink">machine</span>
          </span>
        </span>
        {TABS.map((tab) => {
          const on = active === tab.path;
          return (
            <button
              key={tab.path}
              type="button"
              onClick={() => navigate(tab.path)}
              aria-current={on ? "page" : undefined}
              className={cx(
                "relative flex flex-1 flex-col items-center justify-center gap-1 pb-1.5 pt-2.5 text-[11px]",
                "md:h-[60px] md:flex-none md:flex-row md:gap-2 md:px-3 md:py-0 md:text-sm",
                on ? "font-semibold text-accent md:text-text" : "text-dim hover:text-text",
              )}
            >
              <span className="md:hidden">
                <tab.icon size={22} />
              </span>
              {tab.label}
              {on ? (
                <span className="absolute inset-x-3 -bottom-px hidden h-0.5 rounded-full bg-accent md:block" />
              ) : null}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
