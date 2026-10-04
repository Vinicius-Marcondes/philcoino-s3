/* The reset page (reached from the email, signed out) and the account page
 * (signed in): the two halves of owning a password the browser can change.
 *
 * Errors are the server's own sentences. It is the one that knows the minimum
 * length and which check failed, and repeating its rules here would be a second
 * copy to fall out of step.
 */

import { useEffect, useState, type ReactNode } from "react";

import { api, ApiError } from "../api/client.js";
import { linkProps, navigate } from "../router.js";
import { Button, Card, ErrorNote } from "../components/Common.js";

const INPUT = "w-full rounded-lg border border-line bg-card px-3 py-2 text-sm";

const reason = (e: unknown) => (e instanceof ApiError ? e.message : "something went wrong");

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-dim">
      {label}
      {children}
    </label>
  );
}

/** Choose a new password from a reset link. */
export function Reset({ token: fromUrl, onIn }: { token: string; onIn: () => void }) {
  /* Held in state and taken out of the address bar at once, so the token does
   * not sit in history or get copied along with the URL. It is single-use, but
   * an unused one is still a way in for thirty minutes. */
  const [token] = useState(fromUrl);
  useEffect(() => {
    if (fromUrl !== "") navigate("/reset", true);
  }, [fromUrl]);

  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 px-6">
      <div>
        <h1 className="text-lg font-semibold">new password</h1>
        <p className="mt-1 text-sm text-dim">
          At least 12 characters. Every other signed-in browser is signed out.
        </p>
      </div>
      {token === "" ? (
        <ErrorNote>This page needs the link from the reset email.</ErrorNote>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (password !== again) return setError("The two do not match.");
            setBusy(true);
            setError(null);
            api.password
              .reset(token, password)
              .then(() => {
                navigate("/", true);
                onIn();
              })
              .catch((e: unknown) => setError(reason(e)))
              .finally(() => setBusy(false));
          }}
        >
          <input
            type="password"
            autoFocus
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="new password"
            className={INPUT}
          />
          <input
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            placeholder="again"
            className={INPUT}
          />
          <Button type="submit" kind="accent" disabled={busy || password === ""}>
            set password
          </Button>
        </form>
      )}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <a {...linkProps("/")} className="text-xs text-dim hover:text-text">
        back to sign in
      </a>
    </div>
  );
}

/** Change the password, or the address resets are sent to. */
export function Account() {
  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      <PasswordCard />
      <EmailCard />
    </div>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Card title="password">
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (next !== again) return setNote({ ok: false, text: "The two do not match." });
          setBusy(true);
          setNote(null);
          api.account
            .setPassword(current, next)
            .then(() => {
              setCurrent("");
              setNext("");
              setAgain("");
              setNote({ ok: true, text: "Changed. Every other browser is signed out." });
            })
            .catch((e: unknown) => setNote({ ok: false, text: reason(e) }))
            .finally(() => setBusy(false));
        }}
      >
        <Field label="current">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={INPUT} />
        </Field>
        <Field label="new — at least 12 characters">
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={INPUT} />
        </Field>
        <Field label="new, again">
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={INPUT} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" kind="accent" disabled={busy || current === "" || next === ""}>
            change password
          </Button>
          {note !== null && (note.ok ? <span className="text-xs text-dim">{note.text}</span> : <ErrorNote>{note.text}</ErrorNote>)}
        </div>
      </form>
    </Card>
  );
}

function EmailCard() {
  const [email, setEmail] = useState("");
  const [current, setCurrent] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.account
      .get()
      .then((a) => setEmail(a.email))
      .catch((e: unknown) => setNote({ ok: false, text: reason(e) }));
  }, []);

  return (
    <Card title="reset address">
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setNote(null);
          api.account
            .setEmail(email, current)
            .then((a) => {
              setEmail(a.email);
              setCurrent("");
              setNote({ ok: true, text: "Saved." });
            })
            .catch((e: unknown) => setNote({ ok: false, text: reason(e) }))
            .finally(() => setBusy(false));
        }}
      >
        <Field label="where a reset link is sent">
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
        </Field>
        <Field label="current password">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={INPUT} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" kind="accent" disabled={busy || email === "" || current === ""}>
            save
          </Button>
          {note !== null && (note.ok ? <span className="text-xs text-dim">{note.text}</span> : <ErrorNote>{note.text}</ErrorNote>)}
        </div>
      </form>
    </Card>
  );
}
