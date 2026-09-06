import { useEffect, useState } from "react";

import { api, type CoffeeWithCount } from "../api/client.js";
import { Button, Card, cx, Empty, formatWhen, Spinner } from "../components/Common.js";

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
        <NewCoffee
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
            `${coffee.shot_count} shot${coffee.shot_count === 1 ? "" : "s"}`,
            coffee.last_pulled === null ? null : `last ${formatWhen(coffee.last_pulled)}`,
          ]
            .filter((x) => x !== null && x !== "")
            .join(" · ")}
        </div>
      </div>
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

function NewCoffee({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({
    name: "",
    roaster: "",
    origin: "",
    process: "",
    roast_date: "",
  });
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  return (
    <Card title="a new bag">
      <form
        className="grid gap-3 px-4 py-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void api.coffees.create(f).then(onDone);
        }}
      >
        <Text label="name" value={f.name} onChange={(v) => set("name", v)} autoFocus />
        <Text label="roaster" value={f.roaster} onChange={(v) => set("roaster", v)} />
        <Text label="origin" value={f.origin} onChange={(v) => set("origin", v)} />
        <Text label="process" value={f.process} onChange={(v) => set("process", v)} />
        <label className="block">
          <span className="text-[11px] uppercase tracking-wider text-dim">roast date</span>
          <input
            type="date"
            value={f.roast_date}
            onChange={(e) => set("roast_date", e.target.value)}
            className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1.5 text-sm"
          />
        </label>
        <div className="flex items-end">
          <Button type="submit" kind="accent" disabled={f.name.trim() === ""}>
            add
          </Button>
        </div>
      </form>
    </Card>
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
