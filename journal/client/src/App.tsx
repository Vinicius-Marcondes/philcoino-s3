import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { api, ApiError } from "./api/client.js";
import { linkProps, useRoute } from "./router.js";
import { buttonClass, cx, ErrorNote, Spinner, TextInput, Toaster } from "./components/Common.js";
import { Gate } from "./components/Gate.js";
import * as I from "./components/Icons.js";
import { ThemeSwitch } from "./components/ThemeSwitch.js";
import { Dashboard } from "./screens/Dashboard.js";
import { Shots } from "./screens/Shots.js";
import { Shot } from "./screens/Shot.js";
import { Compare } from "./screens/Compare.js";
import { Upload } from "./screens/Upload.js";
import { Coffees } from "./screens/Coffees.js";
import { Recipes } from "./screens/Recipes.js";
import { Account, Reset } from "./screens/Account.js";

/* The four places. Upload is not among them: importing is something you DO,
 * and it sits as the one filled button in the bar rather than as a fifth tab
 * that looks like somewhere to go and read. `match` is the first path segment
 * that lights the tab, so /compare and /shots/<id> both count as Shots. */
const TABS: { path: string; label: string; match: string[]; icon: (p: { size?: number }) => ReactNode }[] = [
  { path: "/", label: "Home", match: [""], icon: I.Home },
  { path: "/shots", label: "Shots", match: ["shots", "compare"], icon: I.List },
  { path: "/coffees", label: "Beans", match: ["coffees"], icon: I.Bean },
  { path: "/recipes", label: "Recipes", match: ["recipes"], icon: I.Profile },
];

type Auth = "checking" | "in" | "out";

/* Injected by vite.config.ts. Declared here rather than in a .d.ts so the
 * constant and its declaration stay in each other's sight. */
declare const __JOURNAL_VERSION__: string;
const JOURNAL_VERSION = __JOURNAL_VERSION__;

/* Written into index.html by the server (server/src/spa.ts), from MACHINE_URL.
 * Empty when the operator set it to `off`, and the link is then hidden. */
const MACHINE_URL = (globalThis as { __MACHINE_URL__?: string }).__MACHINE_URL__ ?? "";

export function App() {
  const [auth, setAuth] = useState<Auth>("checking");
  const route = useRoute();

  useEffect(() => {
    api.session
      .check()
      .then(() => setAuth("in"))
      .catch(() => setAuth("out"));
  }, []);

  /* Any 401 from anywhere drops back to the login screen. The cookie lasts
   * thirty days, so this fires when it expires or when SESSION_SECRET was
   * rotated — both of which should look like being logged out, not like every
   * screen failing to load. */
  const onUnauthorised = useCallback(() => setAuth("out"), []);
  useEffect(() => {
    const handler = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof ApiError && e.reason.status === 401) onUnauthorised();
    };
    window.addEventListener("unhandledrejection", handler);
    return () => window.removeEventListener("unhandledrejection", handler);
  }, [onUnauthorised]);

  /* Ahead of the auth gate: the reset link is for someone who cannot sign in,
   * and it must not be swallowed by the login screen. */
  if (route.segments[0] === "reset") {
    return <Reset token={route.query.get("token") ?? ""} onIn={() => setAuth("in")} />;
  }
  if (auth === "checking") return <Spinner label="opening the journal" />;
  if (auth === "out") return <Login onIn={() => setAuth("in")} />;
  return (
    <>
      <Shell onOut={() => setAuth("out")} />
      <Toaster />
    </>
  );
}

function Login({ onIn }: { onIn: () => void }) {
  const [forgot, setForgot] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const flip = () => {
    setForgot(!forgot);
    setValue("");
    setError(null);
    setSent(false);
  };

  return (
    <Gate
      subtitle={
        forgot
          ? "A reset link goes to the address on the account."
          : "Shots, graphs and the notes the machine can't take."
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          (forgot
            ? api.password.forgot(value).then(() => setSent(true))
            : api.session.login(value).then(onIn)
          )
            .catch((e: unknown) =>
              setError(
                e instanceof ApiError && e.status === 429
                  ? "Too many tries. Wait a few minutes."
                  : forgot
                    ? e instanceof ApiError
                      ? e.message
                      : "That did not go through."
                    : "That is not the password.",
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="label">{forgot ? "Email" : "Password"}</span>
          <TextInput
            key={forgot ? "email" : "password"}
            type={forgot ? "email" : "password"}
            autoComplete={forgot ? "email" : "current-password"}
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-11 text-[15px]"
          />
        </label>
        <button
          type="submit"
          disabled={busy || value === "" || sent}
          className={cx(buttonClass("accent", "lg"), "h-11 w-full")}
        >
          {forgot ? "Send a reset link" : "Open the journal"}
        </button>
        {/* The same words whether or not the address matched: the server does
            not say, so neither can this. */}
        {sent && (
          <p className="text-sm text-dim">
            If that address is on the account, a link is on its way. It expires in 30 minutes.
          </p>
        )}
        {error !== null && <ErrorNote>{error}</ErrorNote>}
        <button type="button" onClick={flip} className="self-center text-[13px] text-dim hover:text-text">
          {forgot ? "Back to sign in" : "Forgot the password?"}
        </button>
      </form>
    </Gate>
  );
}

function Shell({ onOut }: { onOut: () => void }) {
  const route = useRoute();
  const [head, id] = route.segments;

  /* The count on the Shots tab: how many shots have neither notes nor a
   * rating. Refetched on every navigation, so writing one up and moving on
   * takes the number down without a reload — the dashboard endpoint is the
   * one that already counts it, and a single operator's archive makes the
   * extra request free. */
  const [unjournaled, setUnjournaled] = useState(0);
  useEffect(() => {
    void api
      .dashboard()
      .then((d) => setUnjournaled(d.unjournaled))
      .catch(() => undefined);
  }, [route.path]);

  /* Every route starts at the top. Without this a long shot list scrolled to
   * the bottom opens the next shot at the same offset, below its own chart. */
  /* Braced, not `() => window.scrollTo(0, 0)`. Current Chrome returns a Promise
   * from scrollTo, an arrow returning it hands React a non-function "cleanup",
   * and React then throws calling it — which blanked every page. */
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.path]);

  const screen =
    head === undefined ? (
      <Dashboard />
    ) : head === "shots" && id !== undefined ? (
      <Shot id={id} />
    ) : head === "shots" ? (
      /* Keyed on the query, so following a link that changes the filter —
       * "See all" from Home, a bean's shot count — starts the list fresh
       * rather than keeping the filters it was mounted with. */
      <Shots
        key={route.query.toString()}
        recipeHash={route.query.get("recipe") ?? ""}
        initialFilter={route.query.get("show") === "unjournaled" ? "unjournaled" : "all"}
        initialCoffee={route.query.get("coffee") ?? ""}
      />
    ) : head === "compare" ? (
      <Compare ids={(route.query.get("ids") ?? "").split(",").filter((s) => s !== "")} />
    ) : head === "upload" ? (
      <Upload />
    ) : head === "recipes" ? (
      <Recipes />
    ) : head === "coffees" ? (
      <Coffees />
    ) : head === "account" ? (
      <Account />
    ) : (
      <div className="p-12 text-center text-sm text-dim">No such page.</div>
    );

  const active = (t: (typeof TABS)[number]) => t.match.includes(head ?? "");

  return (
    <div className="min-h-screen pb-24 md:pb-0">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/85 backdrop-blur-md">
        <nav
          aria-label="Primary"
          className="mx-auto flex h-14 max-w-[1200px] items-center gap-1 px-4 sm:px-6 md:h-[60px]"
        >
          <a {...linkProps("/")} className="mr-4 flex items-center gap-2.5 text-text md:mr-5">
            <I.Mark />
            {/* The two words share a baseline, not a centre line: a 15 px sans
                and a 14 px mono have boxes that centre at different heights, which reads as
                "journal" floating beside the name rather than under its line. */}
            <span className="inline-flex items-baseline gap-1">
              <span className="text-[15px] font-semibold leading-none tracking-[-0.02em]">philcoino</span>
              <span className="label hidden text-[12px] leading-none text-brass-ink sm:inline">journal</span>
            </span>
          </a>
          {TABS.map((t) => (
            <a
              key={t.path}
              {...linkProps(t.path)}
              aria-current={active(t) ? "page" : undefined}
              className={cx(
                "relative hidden h-[60px] items-center gap-2 px-3 text-sm transition-colors md:flex",
                active(t) ? "font-medium text-text" : "text-dim hover:text-text",
              )}
            >
              {t.label}
              {t.path === "/shots" && unjournaled > 0 && (
                <span
                  className="rounded-full bg-warn-soft px-1.5 font-mono text-[11px] text-warn-ink"
                  title={`${unjournaled} without notes`}
                >
                  {unjournaled}
                </span>
              )}
              {active(t) && (
                <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-accent" />
              )}
            </a>
          ))}
          <span className="flex-1" />
          {/* The machine's OWN interface, in a new tab. A plain link, and
              deliberately not linkProps(): it leaves the journal entirely, so
              the base path has nothing to do with it. The journal never
              fetches from the machine — the browser follows this link, and
              only works if it is on the machine's network. See
              docs/07-journal.md. */}
          {MACHINE_URL !== "" && (
            <a
              href={MACHINE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden h-9 items-center gap-1.5 px-2.5 text-[13px] text-dim hover:text-text sm:inline-flex"
              title="Open the machine's own interface — needs its network"
            >
              Machine
              <I.External size={12} />
            </a>
          )}
          <a
            {...linkProps("/upload")}
            aria-current={head === "upload" ? "page" : undefined}
            className={cx(
              buttonClass("accent", "sm"),
              "hidden h-9 px-3.5 md:inline-flex",
              head === "upload" && "ring-[3px] ring-accent-soft",
            )}
          >
            <I.Upload size={14} />
            Import
          </a>
          <AccountMenu onOut={onOut} active={head === "account"} />
        </nav>
      </header>

      <main className="mx-auto max-w-[1200px] px-4 pb-16 pt-6 sm:px-6 md:pt-8">{screen}</main>

      {/* Phone: the same four places and the same one action, at the bottom
          where a thumb is. The import button is raised out of the bar because
          it is the one thing on a phone that starts work rather than reading
          it. */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-20 grid h-[72px] grid-cols-5 items-center border-t border-line bg-card/90 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      >
        {TABS.slice(0, 2).map((t) => (
          <BottomTab key={t.path} tab={t} on={active(t)} dot={t.path === "/shots" && unjournaled > 0} />
        ))}
        <a
          {...linkProps("/upload")}
          aria-label="Import shots"
          className="flex h-[52px] w-[52px] items-center justify-center justify-self-center rounded-md bg-accent text-accent-ink shadow-pop"
        >
          <I.Upload size={22} />
        </a>
        {TABS.slice(2).map((t) => (
          <BottomTab key={t.path} tab={t} on={active(t)} />
        ))}
      </nav>
    </div>
  );
}

function BottomTab({
  tab,
  on,
  dot,
}: {
  tab: (typeof TABS)[number];
  on: boolean;
  dot?: boolean;
}) {
  return (
    <a
      {...linkProps(tab.path)}
      aria-current={on ? "page" : undefined}
      className={cx(
        "relative flex flex-col items-center gap-1 text-[11px]",
        on ? "font-medium text-text" : "text-dim",
      )}
    >
      <tab.icon size={22} />
      {tab.label}
      {dot === true && (
        <span className="absolute -top-0.5 left-1/2 ml-2 h-2 w-2 rounded-full bg-warn ring-2 ring-card" />
      )}
    </a>
  );
}

/** Account, the build, and sign out, behind the one round button. They were
 *  three loose links in the bar; none of them is visited often enough to earn
 *  a place there. The version stays one click away because the question it
 *  answers — "did my deploy land?" — is asked from whatever page is open. See
 *  docs/08-releases.md. */
function AccountMenu({ onOut, active }: { onOut: () => void; active: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const route = useRoute();

  useEffect(() => setOpen(false), [route.path]);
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

  const row = "flex h-9 items-center gap-2.5 rounded-sm px-2.5 text-[13px] hover:bg-surface-2";

  return (
    <div ref={root} className="relative ml-1.5">
      <button
        type="button"
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "flex h-9 w-9 items-center justify-center rounded-full border bg-surface-2 transition-colors",
          active || open ? "border-accent text-accent" : "border-line text-dim hover:text-text",
        )}
      >
        <I.User />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-2 flex w-64 flex-col rounded-sm border border-line bg-card p-1.5 shadow-pop"
        >
          <a role="menuitem" {...linkProps("/account")} className={cx(row, "text-text")}>
            Account &amp; password
          </a>
          {MACHINE_URL !== "" && (
            <a
              role="menuitem"
              href={MACHINE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={cx(row, "text-text sm:hidden")}
            >
              Open the machine <I.External size={12} />
            </a>
          )}
          <button
            role="menuitem"
            type="button"
            onClick={() => void api.session.logout().then(onOut)}
            className={cx(row, "text-left text-text")}
          >
            Sign out
          </button>
          <div className="my-1 h-px bg-line" />
          <div className="flex flex-col gap-2 px-2.5 py-2">
            <span className="label text-[10px]">Appearance</span>
            <ThemeSwitch />
          </div>
          <div className="my-1 h-px bg-line" />
          <div className="flex items-center justify-between px-2.5 py-1.5" title="journal build">
            <span className="label text-[10px]">Build</span>
            <span className="font-mono text-[11px] text-dim">{JOURNAL_VERSION}</span>
          </div>
        </div>
      )}
    </div>
  );
}
