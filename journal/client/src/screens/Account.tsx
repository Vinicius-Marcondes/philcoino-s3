/* The reset page (reached from the email, signed out) and the account page
 * (signed in): the two halves of owning a password the browser can change.
 *
 * Errors are the server's own sentences. It is the one that knows the minimum
 * length and which check failed, and repeating its rules here would be a second
 * copy to fall out of step.
 */

import { useEffect, useState } from "react";

import type { DeviceToken } from "shared";

import { api, ApiError } from "../api/client.js";
import { Gate } from "../components/Gate.js";
import { linkProps, navigate } from "../router.js";
import { Button, Card, ErrorNote, Field, INPUT, PageHeader } from "../components/Common.js";

const reason = (e: unknown) => (e instanceof ApiError ? e.message : "something went wrong");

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
    <Gate subtitle="At least 12 characters. Every other signed-in browser is signed out.">
      {token === "" ? (
        <ErrorNote>This page needs the link from the reset email.</ErrorNote>
      ) : (
        <form
          className="flex flex-col gap-3"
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
          <Field label="New password">
            <input
              type="password"
              autoFocus
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${INPUT} h-11`}
            />
          </Field>
          <Field label="Again">
            <input
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              className={`${INPUT} h-11`}
            />
          </Field>
          <Button type="submit" kind="accent" size="lg" disabled={busy || password === ""}>
            Set password
          </Button>
        </form>
      )}
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <a {...linkProps("/")} className="self-center text-[13px] text-dim hover:text-text">
        Back to sign in
      </a>
    </Gate>
  );
}

/** Change the password, or the address resets are sent to. */
export function Account() {
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      <PageHeader title="Account" description="One password, one address for resets. Changing the password signs every other browser out." />
      <PasswordCard />
      <EmailCard />
      <DevicesCard />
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
    <Card heading="Password">
      <form
        className="flex flex-col gap-4 p-5"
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
        <Field label="Current">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={`${INPUT} h-10`} />
        </Field>
        <Field label="New" hint="At least 12 characters.">
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={`${INPUT} h-10`} />
        </Field>
        <Field label="New, again">
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={`${INPUT} h-10`} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" kind="accent" disabled={busy || current === "" || next === ""}>
            Change password
          </Button>
          {note !== null && (note.ok ? <span className="text-[13px] text-ok-ink">{note.text}</span> : <ErrorNote>{note.text}</ErrorNote>)}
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
    <Card heading="Reset address">
      <form
        className="flex flex-col gap-4 p-5"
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
        <Field label="Email" hint="Where a reset link is sent.">
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={`${INPUT} h-10`} />
        </Field>
        <Field label="Current password">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={`${INPUT} h-10`} />
        </Field>
        <div className="flex items-center gap-3">
          <Button type="submit" kind="accent" disabled={busy || email === "" || current === ""}>
            Save
          </Button>
          {note !== null && (note.ok ? <span className="text-[13px] text-ok-ink">{note.text}</span> : <ErrorNote>{note.text}</ErrorNote>)}
        </div>
      </form>
    </Card>
  );
}

/** Tokens for the machine's panel. One lets the panel list, add, edit and
 *  delete recipes and upload finished shots — nothing else here. The machine
 *  serves it to anyone on its Wi-Fi, so revoke it here if that ever matters. */
function DevicesCard() {
  const [tokens, setTokens] = useState<DeviceToken[]>([]);
  const [name, setName] = useState("Philcoino");
  const [fresh, setFresh] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.tokens
      .list()
      .then((r) => setTokens(r.tokens))
      .catch((e: unknown) => setNote({ ok: false, text: reason(e) }));
  useEffect(() => {
    void load();
  }, []);

  const when = (iso: string | null) => (iso === null ? "never" : new Date(iso).toLocaleString());

  return (
    <Card heading="Devices">
      <div className="flex flex-col gap-4 p-5">
        <p className="text-[13px] text-dim">
          A token for the machine: paste it in the panel under Settings → Journal. It reads and edits recipes and uploads
          shots, and opens nothing else.
        </p>
        <form
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setNote(null);
            api.tokens
              .create(name.trim())
              .then((r) => {
                setFresh(r.token);
                return load();
              })
              .catch((e: unknown) => setNote({ ok: false, text: reason(e) }))
              .finally(() => setBusy(false));
          }}
        >
          <Field label="Name" className="flex-1">
            <input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} className={`${INPUT} h-10`} />
          </Field>
          <Button type="submit" kind="accent" disabled={busy || name.trim() === ""}>
            Generate
          </Button>
        </form>
        {fresh !== null && (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-sunken p-3">
            <span className="label">Copy it now — it is not shown again</span>
            <code className="break-all font-mono text-[13px] text-text">{fresh}</code>
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(fresh)
                    .then(() => setNote({ ok: true, text: "Copied." }))
                    .catch(() => setNote({ ok: false, text: "Copy failed — select it by hand." }))
                }
              >
                Copy
              </Button>
              <Button size="sm" kind="ghost" onClick={() => setFresh(null)}>
                Done
              </Button>
            </div>
          </div>
        )}
        {tokens.length > 0 && (
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
            {tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-text">{t.name}</span>
                  <span className="font-mono text-[12px] text-dim">
                    created {when(t.created_at)} · last used {when(t.last_used_at)}
                  </span>
                </div>
                <Button
                  size="sm"
                  kind="danger"
                  onClick={() => {
                    if (!confirm(`Revoke "${t.name}"? The machine stops reaching the journal until it gets a new one.`)) return;
                    api.tokens
                      .revoke(t.id)
                      .then(load)
                      .catch((e: unknown) => setNote({ ok: false, text: reason(e) }));
                  }}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
        {note !== null && (note.ok ? <span className="text-[13px] text-ok-ink">{note.text}</span> : <ErrorNote>{note.text}</ErrorNote>)}
      </div>
    </Card>
  );
}
