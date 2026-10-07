import { useEffect, useState } from "react";

import type { Coffee } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { linkProps } from "../router.js";
import {
  Button,
  Card,
  cx,
  Empty,
  ErrorNote,
  Field,
  formatWhen,
  PageHeader,
  Segmented,
  Spinner,
  TextArea,
  TextInput,
  toast,
} from "../components/Common.js";
import * as I from "../components/Icons.js";

export function Coffees() {
  const [coffees, setCoffees] = useState<CoffeeWithCount[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [show, setShow] = useState<"open" | "finished">("open");

  const reload = () => void api.coffees.list().then((r) => setCoffees(r.coffees));
  useEffect(reload, []);

  if (coffees === null) return <Spinner />;

  const live = coffees.filter((c) => !c.archived);
  const archived = coffees.filter((c) => c.archived);
  const list = show === "open" ? live : archived;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Beans"
        description="The bag a shot was pulled on. Set one on a shot and Home starts reading grind against taste for whatever you're drinking now."
      >
        <Segmented
          label="Show"
          value={show}
          onChange={setShow}
          options={[
            { value: "open", label: <>Open <span className="font-mono text-dim">{live.length}</span></> },
            {
              value: "finished",
              label: <>Finished <span className="font-mono text-dim">{archived.length}</span></>,
            },
          ]}
        />
        <Button kind="ink" onClick={() => setAdding((a) => !a)} aria-pressed={adding}>
          {adding ? <I.Close size={12} /> : <I.Plus size={14} />}
          {adding ? "Cancel" : "Add a bean"}
        </Button>
      </PageHeader>

      <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr))]">
        {adding && (
          <CoffeeForm
            onCancel={() => setAdding(false)}
            onDone={() => {
              setAdding(false);
              setShow("open");
              reload();
            }}
          />
        )}
        {list.map((c, i) => (
          <BeanCard
            key={c.id}
            coffee={c}
            current={show === "open" && i === 0 && c.last_pulled !== null}
            onChanged={reload}
          />
        ))}
      </div>

      {list.length === 0 && !adding && (
        <Card>
          <Empty
            action={
              show === "open" ? (
                <Button kind="accent" onClick={() => setAdding(true)}>
                  <I.Plus size={14} /> Add a bean
                </Button>
              ) : undefined
            }
          >
            {show === "open" ? "Nothing open. Add the bag you are drinking." : "No finished bags yet."}
          </Empty>
        </Card>
      )}
    </div>
  );
}

/** Days off roast, as a ruler from 0 to 35 with a tick a week. Drawn as a
 *  scale rather than coloured into a "good window": when a bag peaks is the
 *  roaster's and the operator's call, and the journal has no data to make it. */
function RoastRuler({ roasted }: { roasted: string }) {
  const days = Math.floor((Date.now() - new Date(roasted).getTime()) / 86400000);
  if (!Number.isFinite(days) || days < 0) return null;
  const SPAN = 35;
  const at = Math.min(days, SPAN) / SPAN;
  return (
    <div className="flex flex-col gap-1.5 px-5 pb-4">
      <div className="flex justify-between text-xs">
        <span className="text-dim">Off roast</span>
        <span className="font-mono">
          {days} day{days === 1 ? "" : "s"}
          {days > SPAN && "+"}
        </span>
      </div>
      <div className="relative h-[18px]" aria-hidden="true">
        <div className="absolute inset-x-0 top-[7px] h-1 rounded-full bg-sunken" />
        <div className="absolute left-0 top-[7px] h-1 rounded-full bg-text" style={{ width: `${at * 100}%` }} />
        {[0, 7, 14, 21, 28, 35].map((d) => (
          <span
            key={d}
            className="absolute top-[14px] h-1 w-px bg-line-strong"
            style={{ left: `${(d / SPAN) * 100}%` }}
          />
        ))}
        <span
          className="absolute top-[5px] h-2 w-2 -translate-x-1/2 rounded-full border-2 border-text bg-card"
          style={{ left: `${at * 100}%` }}
        />
      </div>
    </div>
  );
}

function BeanCard({
  coffee,
  current,
  onChanged,
}: {
  coffee: CoffeeWithCount;
  current: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <CoffeeForm
        coffee={coffee}
        onCancel={() => setEditing(false)}
        onDone={() => {
          setEditing(false);
          onChanged();
        }}
      />
    );
  }

  return (
    <article className="flex flex-col rounded-[14px] border border-line bg-card shadow-raised">
      <div className="flex flex-col gap-1 px-5 pb-3.5 pt-[18px]">
        {/* "Most recent" is the server's order: open bags first, then by their
            latest shot, so the first open bag with a shot is the one being
            dialled in. */}
        <div className="flex items-center gap-2">
          <span
            className={cx(
              "h-[7px] w-[7px] rounded-full",
              coffee.archived ? "bg-line-strong" : current ? "bg-accent ring-[3px] ring-accent/15" : "bg-line-strong",
            )}
          />
          <span className={cx("label text-[10px]", current && "text-accent")}>
            {coffee.archived ? "Finished" : current ? "Most recent" : "Open"}
          </span>
        </div>
        <h2 className={cx("mt-1 text-[19px] font-semibold tracking-[-0.015em]", coffee.archived && "text-dim")}>
          {coffee.name}
        </h2>
        <span className="text-[13px] text-dim">
          {[coffee.roaster, coffee.origin, coffee.process].filter((x) => x !== null && x !== "").join(" · ") ||
            "No details yet"}
        </span>
      </div>

      {coffee.roast_date !== null && !coffee.archived && <RoastRuler roasted={coffee.roast_date} />}

      {coffee.notes !== null && (
        <p className="line-clamp-3 whitespace-pre-line px-5 pb-4 text-[13px] leading-relaxed text-dim">
          {coffee.notes}
        </p>
      )}

      <dl className="mt-auto grid grid-cols-3 border-t border-line">
        <div className="px-5 py-3">
          <dt className="label text-[10px]">Shots</dt>
          <dd className="mt-0.5 font-mono text-[17px]">{coffee.shot_count}</dd>
        </div>
        <div className="border-l border-line px-5 py-3">
          <dt className="label text-[10px]">Roasted</dt>
          <dd className={cx("mt-0.5 font-mono text-[13px] leading-[26px]", coffee.roast_date === null && "text-faint")}>
            {coffee.roast_date ?? "—"}
          </dd>
        </div>
        <div className="border-l border-line px-5 py-3">
          <dt className="label text-[10px]">Last shot</dt>
          <dd className={cx("mt-0.5 truncate text-[13px] leading-[26px]", coffee.last_pulled === null && "text-faint")}>
            {coffee.last_pulled === null ? "—" : formatWhen(coffee.last_pulled)}
          </dd>
        </div>
      </dl>

      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        {coffee.shot_count > 0 ? (
          <a {...linkProps(`/shots?coffee=${coffee.id}`)} className="px-1 text-[13px] text-accent hover:text-accent-hover">
            {coffee.shot_count} shot{coffee.shot_count === 1 ? "" : "s"}
          </a>
        ) : (
          <span className="px-1 text-[13px] text-faint">No shots yet</span>
        )}
        <span className="flex-1" />
        <Button size="sm" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button
          size="sm"
          kind="ghost"
          onClick={() =>
            void api.coffees.patch(coffee.id, { archived: !coffee.archived }).then(() => {
              toast(coffee.archived ? `${coffee.name} reopened` : `${coffee.name} finished`);
              onChanged();
            })
          }
        >
          {coffee.archived ? "Reopen" : "Finish bag"}
        </Button>
        {coffee.shot_count === 0 && (
          <Button
            size="sm"
            kind="danger"
            onClick={() => void api.coffees.remove(coffee.id).then(onChanged)}
          >
            Delete
          </Button>
        )}
      </footer>
    </article>
  );
}

/** Adds a bag, or corrects one already saved. One form for both, so a field
 *  added to one cannot be forgotten in the other: a bag with shots on it
 *  cannot be deleted and re-entered, so whatever add can set, edit must too. */
function CoffeeForm({
  coffee,
  onDone,
  onCancel,
}: {
  coffee?: Coffee;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [f, setF] = useState({
    name: coffee?.name ?? "",
    roaster: coffee?.roaster ?? "",
    origin: coffee?.origin ?? "",
    process: coffee?.process ?? "",
    roast_date: coffee?.roast_date ?? "",
    opened_on: coffee?.opened_on ?? "",
    notes: coffee?.notes ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  return (
    <form
      className="flex flex-col gap-3 rounded-[14px] border-[1.5px] border-dashed border-line-strong bg-surface-2 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        /* Every field is sent, empty ones included: the server reads "" as
         * null, which is how a field filled in by mistake gets cleared. */
        const saved =
          coffee === undefined ? api.coffees.create(f) : api.coffees.patch(coffee.id, f);
        void saved
          .then(() => {
            toast(coffee === undefined ? `${f.name} added` : "Saved");
            onDone();
          })
          .catch((err: Error) => setError(err.message));
      }}
    >
      <span className="label">{coffee === undefined ? "New bean" : `Edit ${coffee.name}`}</span>
      <Field label="Name">
        <TextInput autoFocus value={f.name} onChange={(e) => set("name", e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Roaster">
          <TextInput value={f.roaster} onChange={(e) => set("roaster", e.target.value)} />
        </Field>
        <Field label="Origin">
          <TextInput value={f.origin} onChange={(e) => set("origin", e.target.value)} />
        </Field>
        <Field label="Process">
          <TextInput value={f.process} onChange={(e) => set("process", e.target.value)} />
        </Field>
        <Field label="Roasted on">
          <TextInput type="date" value={f.roast_date} onChange={(e) => set("roast_date", e.target.value)} />
        </Field>
        <Field label="Opened on" className="col-span-2 sm:col-span-1">
          <TextInput type="date" value={f.opened_on} onChange={(e) => set("opened_on", e.target.value)} />
        </Field>
      </div>
      <Field label="Notes">
        <TextArea rows={4} value={f.notes} onChange={(e) => set("notes", e.target.value)} />
      </Field>
      {error !== null && <ErrorNote>{error}</ErrorNote>}
      <div className="flex justify-end gap-2 pt-1">
        {onCancel !== undefined && (
          <Button kind="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" kind="accent" disabled={f.name.trim() === ""}>
          {coffee === undefined ? "Add bean" : "Save"}
        </Button>
      </div>
    </form>
  );
}
