import { useCallback, useEffect, useState } from "react";

import { cx } from "./cx";
import { Recipes } from "./screens/Recipes";
import { Live } from "./screens/Live";
import { Scale } from "./screens/Scale";
import { Settings } from "./screens/Settings";
import { useMachine } from "./store/machine";

const TABS = [
  { path: "/", label: "Live" },
  { path: "/recipes", label: "Recipes" },
  { path: "/scale", label: "Scale" },
  { path: "/settings", label: "Settings" },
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
    /* max-w-lg so the panel does not stretch across a desktop browser. h-dvh
     * (not h-screen) because mobile Safari's toolbars change the viewport and
     * dvh is the one that tracks it. */
    <div className="mx-auto flex h-dvh max-w-lg flex-col">
      {screen}
      <nav className="flex shrink-0 border-t border-line bg-card pb-[env(safe-area-inset-bottom)]">
        {TABS.map((tab) => (
          <button
            key={tab.path}
            type="button"
            onClick={() => navigate(tab.path)}
            aria-current={active === tab.path ? "page" : undefined}
            className={cx(
              "flex-1 py-2.5 text-[13px] font-semibold",
              active === tab.path ? "text-accent" : "text-dim",
            )}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
