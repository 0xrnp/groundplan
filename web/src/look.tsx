import { type ReactNode, useState } from "react";
import { areaColor } from "./color";
import { type Finding, type FindingKind, label, outsideOf, type Plan, rowCount, type Table } from "./data";
import { Name } from "./name";
import { tableHref } from "./route";

const kinds: { kind: FindingKind; title: string; why: string }[] = [
  {
    kind: "no-primary-key",
    title: "Tables without a primary key",
    why: "Nothing says for certain which row is which, so changing or deleting exactly one is hard. Once such a table is published for logical replication, Postgres refuses updates and deletes on it, unless it is given another way to tell rows apart.",
  },
  {
    kind: "unindexed-foreign-key",
    title: "Foreign keys without an index",
    why: "When a row they point to is deleted, Postgres has to go through a whole table or a whole index to find what still points to it. So do joins that start from that row. It matters on large tables, and hardly on small ones.",
  },
  {
    kind: "redundant-index",
    title: "Indexes that another one covers",
    why: "The other index can do the same work, and every write has to update both. Before dropping one, check on the live database that queries stay fast, since a narrow index can be a little quicker than a wide one.",
  },
];

/** Everything that stands out in the structure, the largest tables first. */
export function Look({ plan }: { plan: Plan }) {
  const found = kinds.map((k) => ({ ...k, findings: plan.findings.filter((f) => f.kind === k.kind) })).filter((k) => k.findings.length > 0);
  return (
    <>
      <header className="title">
        <h1 tabIndex={-1} data-arrive>
          Worth a look
        </h1>
        <p>
          {found.length > 0
            ? "What stands out in how the tables are built. Some of it may be on purpose."
            : "Nothing stands out. groundplan found no table without a primary key, no foreign key without an index, and no index that another one covers."}
        </p>
      </header>
      <div className="look">
        {found.map((k) => (
          <Kind key={k.kind} {...k} plan={plan} />
        ))}
      </div>
    </>
  );
}

const first = 10;

/** One line per table, however many of its keys or indexes are listed. */
function Kind({ title, why, findings, plan }: { title: string; why: string; findings: Finding[]; plan: Plan }) {
  const [all, setAll] = useState(false);
  const rows = (id: string) => plan.stats[id]?.rows ?? -1;
  // The largest first; equal ones stay in order of name.
  const tables = [...Map.groupBy(findings, (f) => f.table)].sort(([a], [b]) => rows(b) - rows(a));
  return (
    <section>
      <h2>
        {title} <small>{findings.length}</small>
      </h2>
      <p>{why}</p>
      <ul>
        {tables.slice(0, all ? undefined : first).map(([id, same]) => {
          const t = plan.table.get(id);
          return (
            t && (
              <li key={id} data-table={id}>
                <TableChip table={t} plan={plan} />
                <div>
                  {same.map((f) => (
                    <p key={keyOf(f)}>
                      <About finding={f} plan={plan} listed />
                    </p>
                  ))}
                </div>
                <small>{rows(id) > 0 && rowCount(plan.stats[id])}</small>
              </li>
            )
          );
        })}
      </ul>
      {tables.length > first && (
        <button type="button" className="show-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${tables.length} tables`}
        </button>
      )}
    </section>
  );
}

export const keyOf = (f: Finding) => [f.kind, f.index, ...(f.columns ?? [])].join("\n");

/** One finding in words. Listed under a heading of its kind, it does not repeat what that says. */
export function About({ finding: f, plan, listed }: { finding: Finding; plan: Plan; listed?: boolean }): ReactNode {
  const table = plan.table.get(f.table);
  const columns = f.columns?.join(" + ");
  if (f.kind === "no-primary-key") {
    const without = listed ? "" : "No primary key. ";
    if (!columns) return `${without}No unique index is ready to become one.`;
    return (
      <>
        {without}
        <strong>{columns}</strong> {f.columns?.length === 1 ? "is" : "are"} already unique, so {f.columns?.length === 1 ? "it" : "they"} could be the key.
      </>
    );
  }
  if (f.kind === "unindexed-foreign-key") {
    const to = plan.table.get(f.to ?? "");
    return (
      <>
        {listed ? "" : f.index ? "No index finds every row by " : "No index finds rows by "}
        <a className="column" href={tableHref(f.table, f.columns?.[0])}>
          {columns}
        </a>
        {listed ? <> points to {to ? <TableChip table={to} plan={plan} known /> : f.to}</> : "."}
        {f.index && (
          <span className="other">
            Only some rows are in <Index name={f.index} table={table} />
          </span>
        )}
      </>
    );
  }
  return (
    <>
      <Index name={f.index} table={table} />
      <span className="other">
        is covered by <Index name={f.coveredBy} table={table} />
      </span>
    </>
  );
}

function Index({ name = "", table }: { name?: string; table?: Table }) {
  const definition = table?.indexes.find((i) => i.name === name)?.definition ?? "";
  // "CREATE INDEX name ON table USING btree (a, b) WHERE c": the part that tells two indexes apart.
  const on = / USING \w+ (.*)$/s.exec(definition)?.[1];
  return (
    <span className="index">
      <Name>{name}</Name> {on && <code>{on}</code>}
    </span>
  );
}

/** Which database a table is in, when the page does not already say so. */
export function Outside({ table, plan }: { table: Table; plan: Plan }) {
  const database = outsideOf(table, plan);
  return database !== undefined && <> <small className="outside-of">{database}</small></>;
}

/** known: the text around it already says which database the table is in. */
export function TableChip({ table, plan, known }: { table: Table; plan: Plan; known?: boolean }) {
  return (
    <a className={`chip ${areaColor(plan, table.area)}`} href={tableHref(table.id)}>
      <Name>{label(table)}</Name>{!known && <Outside table={table} plan={plan} />}
    </a>
  );
}
