import { useEffect, useState } from "react";

import type { Coffee } from "shared";

import { api, type CoffeeWithCount } from "../api/client.js";
import { Button, Card, cx, Empty, ErrorNote, formatWhen, Spinner } from "../components/Common.js";

export function Coffees() {
  const [coffees, setCoffees] = useState<CoffeeWithCount[] | null>(null);
  const [adding, setAdding] = useState(false);

  const reload = () => void api.coffees.list().then((r) => setCoffees(r.coffees));
  useEffect(reload, []);

  if (coffees === null) return <Spinner />;

  const live = coffees.filter((c) => !c.archived);
  const archived = coffees.filter((c) => c.archived);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-dim">
          The bag a shot was pulled on. Attach one to a shot in its journal, and the dashboard
          starts reading grind against taste for whatever you are drinking now.
        </p>
        <Button kind="accent" onClick={() => setAdding((a) => !a)}>
          {adding ? "cancel" : "add a bean"}
        </Button>
      </div>

      {adding && (
        <CoffeeForm
          onDone={() => {
            setAdding(false);
            reload();
          }}
        />
      )}

      <Card title="open">
        {live.length === 0 ? (
          <Empty>Nothing open. Add the bag you are drinking.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {live.map((c) => (
              <Row key={c.id} coffee={c} onChanged={reload} />
            ))}
          </ul>
        )}
      </Card>

      {archived.length > 0 && (
        <Card title="finished">
          <ul className="divide-y divide-line">
            {archived.map((c) => (
              <Row key={c.id} coffee={c} onChanged={reload} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Row({ coffee, onChanged }: { coffee: CoffeeWithCount; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <li className="px-1 py-1">
        <CoffeeForm
          coffee={coffee}
          onCancel={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
        />
      </li>
    );
  }

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className={cx("text-sm font-medium", coffee.archived && "text-dim")}>
          {coffee.name}
          {coffee.roaster !== null && (
            <span className="ml-2 font-normal text-dim">{coffee.roaster}</span>
          )}
        </div>
        <div className="mt-0.5 text-xs text-dim">
          {[
            coffee.origin,
            coffee.process,
            coffee.roast_date === null ? null : `roasted ${coffee.roast_date}`,
            coffee.opened_on === null ? null : `opened ${coffee.opened_on}`,
            `${coffee.shot_count} shot${coffee.shot_count === 1 ? "" : "s"}`,
            coffee.last_pulled === null ? null : `last ${formatWhen(coffee.last_pulled)}`,
          ]
            .filter((x) => x !== null && x !== "")
            .join(" · ")}
        </div>
        {coffee.notes !== null && (
          <div className="mt-0.5 whitespace-pre-line text-xs text-dim">{coffee.notes}</div>
        )}
      </div>
      <Button onClick={() => setEditing(true)}>edit</Button>
      <Button
        onClick={() =>
          void api.coffees.patch(coffee.id, { archived: !coffee.archived }).then(onChanged)
        }
      >
        {coffee.archived ? "reopen" : "finished"}
      </Button>
      {coffee.shot_count === 0 && (
        <Button
          kind="danger"
          onClick={() => void api.coffees.remove(coffee.id).then(onChanged)}
        >
          delete
        </Button>
      )}
    </li>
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
    <Card title={coffee === undefined ? "a new bag" : `edit ${coffee.name}`}>
      <form
        className="grid gap-3 px-4 py-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          /* Every field is sent, empty ones included: the server reads "" as
           * null, which is how a field filled in by mistake gets cleared. */
          const saved =
            coffee === undefined ? api.coffees.create(f) : api.coffees.patch(coffee.id, f);
          void saved.then(onDone).catch((err: Error) => setError(err.message));
        }}
      >
        <Text label="name" value={f.name} onChange={(v) => set("name", v)} autoFocus />
        <Text label="roaster" value={f.roaster} onChange={(v) => set("roaster", v)} />
        <Text label="origin" value={f.origin} onChange={(v) => set("origin", v)} />
        <Text label="process" value={f.process} onChange={(v) => set("process", v)} />
        <DateField label="roast date" value={f.roast_date} onChange={(v) => set("roast_date", v)} />
        <DateField label="opened on" value={f.opened_on} onChange={(v) => set("opened_on", v)} />
        <label className="block sm:col-span-2">
          <span className="text-[11px] uppercase tracking-wider text-dim">notes</span>
          <textarea
            value={f.notes}
            onChange={(e) => set("notes", e.target.value)}
            rows={2}
            className="mt-1 w-full resize-y rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
          />
        </label>
        {error !== null && (
          <div className="sm:col-span-2">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" kind="accent" disabled={f.name.trim() === ""}>
            {coffee === undefined ? "add" : "save"}
          </Button>
          {onCancel !== undefined && <Button onClick={onCancel}>cancel</Button>}
        </div>
      </form>
    </Card>
  );
}

function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-[11px] uppercase tracking-wider text-dim">{label}</span>
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
      />
    </label>
  );
}

function Text({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="block">
      <span className="text-[11px] uppercase tracking-wider text-dim">{label}</span>
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
      />
    </label>
  );
}
