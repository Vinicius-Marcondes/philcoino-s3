import { Recipes } from "./screens/Recipes.js";
import { useCallback, useEffect, useState } from "react";

import { api, ApiError } from "./api/client.js";
import { linkProps, useRoute } from "./router.js";
import { Button, cx, ErrorNote, Spinner } from "./components/Common.js";
import { Dashboard } from "./screens/Dashboard.js";
import { Shots } from "./screens/Shots.js";
import { Shot } from "./screens/Shot.js";
import { Compare } from "./screens/Compare.js";
import { Upload } from "./screens/Upload.js";
import { Coffees } from "./screens/Coffees.js";
import { Account, Reset } from "./screens/Account.js";

const TABS = [
  { path: "/", label: "dashboard" },
  { path: "/shots", label: "shots" },
  { path: "/upload", label: "upload" },
  { path: "/recipes", label: "recipes" },
  { path: "/coffees", label: "coffees" },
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
  return <Shell onOut={() => setAuth("out")} />;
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
    <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 px-6">
      <div>
        <h1 className="text-lg font-semibold">philcoino journal</h1>
        <p className="mt-1 text-sm text-dim">
          {forgot ? "A reset link goes to the address on the account." : "Shots, graphs and notes."}
        </p>
      </div>
      <form
        className="flex gap-2"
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
        <input
          key={forgot ? "email" : "password"}
          type={forgot ? "email" : "password"}
          autoComplete={forgot ? "email" : "current-password"}
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={forgot ? "email" : "password"}
          className="flex-1 rounded-lg border border-line bg-card px-3 py-2 text-sm"
        />
        <Button type="submit" kind="accent" disabled={busy || value === "" || sent}>
          {forgot ? "send" : "open"}
        </Button>
      </form>
      {/* The same words whether or not the address matched: the server does
          not say, so neither can this. */}
      {sent && (
        <p className="text-sm text-dim">
          If that address is on the account, a link is on its way. It expires in 30 minutes.
        </p>
      )}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <button onClick={flip} className="self-start text-xs text-dim hover:text-text">
        {forgot ? "back to sign in" : "forgot the password?"}
      </button>
    </div>
  );
}

function Shell({ onOut }: { onOut: () => void }) {
  const route = useRoute();
  const [head, id] = route.segments;

  const screen =
    head === undefined ? (
      <Dashboard />
    ) : head === "shots" && id !== undefined ? (
      <Shot id={id} />
    ) : head === "shots" ? (
      <Shots recipeHash={route.query.get("recipe") ?? ""} />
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
      <div className="p-8 text-center text-sm text-dim">no such page</div>
    );

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-1 px-4 py-2.5">
          <a {...linkProps("/")} className="mr-3 text-sm font-semibold tracking-tight">
            philcoino <span className="text-dim">journal</span>
          </a>
          {TABS.map((t) => {
            const active = t.path === "/" ? head === undefined : head === t.path.slice(1);
            return (
              <a
                key={t.path}
                {...linkProps(t.path)}
                className={cx(
                  "rounded-lg px-2.5 py-1 text-sm transition-colors",
                  active ? "bg-card font-medium text-text" : "text-dim hover:text-text",
                )}
              >
                {t.label}
              </a>
            );
          })}
          {/* Which build you are looking at. In the header rather than tucked
              into a settings page because the question it answers — "did my
              deploy actually land?" — is asked from whatever page happens to be
              open. See docs/08-releases.md. */}
          <span className="ml-auto text-xs tabular-nums text-dim" title="journal build">
            {JOURNAL_VERSION}
          </span>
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
              className="ml-3 text-xs text-dim hover:text-text"
              title="open the machine's own interface — needs its network"
            >
              machine ↗
            </a>
          )}
          <a
            {...linkProps("/account")}
            className={cx("ml-3 text-xs hover:text-text", head === "account" ? "text-text" : "text-dim")}
          >
            account
          </a>
          <button
            onClick={() => void api.session.logout().then(onOut)}
            className="ml-3 text-xs text-dim hover:text-text"
          >
            sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-5">{screen}</main>
    </div>
  );
}
