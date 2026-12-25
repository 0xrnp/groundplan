import { Check, ChevronRight, ChevronUp, Copy, KeyRound, Route, Waypoints, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Edits } from "./changed";
import { areaColor } from "./color";
import { canCopy, useCopy } from "./copy";
import { byteSize, counted, dayOf, label, type Plan, plural, pointsAnywhere, type Relation, rowCount, shortType, type Table } from "./data";
import { About, keyOf, Outside } from "./look";
import { Name } from "./name";
import { askForPath } from "./pathask";
import { areaHref, tableHref } from "./route";
import { linkName, pointsAt, useSpot } from "./spot";

export function Drawer({
  table,
  plan,
  column,
  alone,
  close,
  open,
  setOpen,
}: {
  table: Table;
  plan: Plan;
  column?: string; // The column to bring into view.
  alone: boolean; // The page is about this table only, instead of it being picked in its area.
  close: string; // Where closing goes.
  open: boolean; // Only matters on a phone, where the panel starts as a header.
  setOpen: (open: boolean) => void;
}) {
  const out = plan.out.get(table.id) ?? [];
  // A link to itself is already under "Points to".
  const into = (plan.in.get(table.id) ?? []).filter((r) => r.from !== table.id).toSorted(
    (a, b) => (plan.pointedBy.get(b.from) ?? 0) - (plan.pointedBy.get(a.from) ?? 0) || a.from.localeCompare(b.from),
  );
  const byColumn = new Map(out.flatMap((r) => r.fromColumns.map((c) => [c, r] as const)));
  const area = plan.area.get(table.area);
  const stat = plan.stats[table.id];
  const readers = plan.readBy.get(table.id) ?? [];
  const users = [...new Set(into.map((r) => r.from)), ...readers];
  const anywhere = pointsAnywhere(table);
  const crosses = (r: Relation) => plan.table.get(r.from)?.database !== plan.table.get(r.to)?.database;
  const findings = plan.findings.filter((f) => f.table === table.id);
  const past = plan.changes.map((c) => ({ ...c, edits: c.edits.filter((e) => e.of === table.id) })).filter((c) => c.edits.length > 0);
  const pointsTo = new Set(out.map((r) => r.to)).size;
  const facts: [string, string | null | undefined | false][] = [
    ["Kind", table.kind !== "table" && `${table.kind[0]?.toUpperCase()}${table.kind.slice(1)}`],
    ["Schema", plan.schemas > 1 && table.schema],
    ["Rows", table.kind !== "view" && rowCount(stat)?.replace(/ rows?$/, "")],
    ["Size", stat && stat.bytes > 0 && byteSize(stat.bytes)],
    ["Split into", table.partitioned && plural(stat?.partitions ?? 0, "partition")],
    ["Row security", table.rowSecurity && "On"],
  ];

  return (
    <aside className={`drawer ${open ? "open" : ""} ${areaColor(plan, table.area)}`} aria-label={`About ${label(table)}`}>
      <header>
        <div>
          {area && (
            <a className="area" href={areaHref(area.id)}>
              {area.name}
            </a>
          )}
          <h1 tabIndex={-1} data-arrive>
            <Name>{label(table)}</Name>
          </h1>
        </div>
        <button type="button" className="icon unfold" aria-expanded={open} aria-label="Details" onClick={() => setOpen(!open)}>
          <ChevronUp />
        </button>
        <CopyName name={label(table)} />
        <a className="icon" href={close} aria-label={`Close ${label(table)}`}>
          <X />
        </a>
      </header>
      <div className="body">
        <div className="actions">
          {!alone && (
            <a className="action" href={tableHref(table.id)}>
              <Waypoints aria-hidden="true" /> Show only what it links to
            </a>
          )}
          {out.length + into.length > 0 && (
            <button type="button" className="action" onClick={() => askForPath(table, plan)}>
              <Route aria-hidden="true" /> Find the path to another table
            </button>
          )}
        </div>
        {table.comment && <p className="comment">{table.comment}</p>}
        <dl className="facts">
          {facts.map(
            ([name, value]) =>
              value && (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
        </dl>

        <Section title="Worth a look" count={findings.length} closed>
          <ul className="findings">
            {findings.map((f) => (
              <li key={keyOf(f)}>
                <About finding={f} plan={plan} />
              </li>
            ))}
          </ul>
        </Section>
        <Section title="Changes" note={past[0] && `last on ${dayOf(past[0].date)}`} count={past.length} closed>
          {past.map((c) => (
            <div key={c.date}>
              <h3>{dayOf(c.date)}</h3>
              <Edits edits={c.edits} plan={plan} />
            </div>
          ))}
        </Section>
        <Section title="Used by" id="pointed-to-by" note={counted(plan, users)} count={users.length}>
          <DeleteRule relations={into} name={table.name} />
          <Links relations={into.filter((r) => !crosses(r))} plan={plan} side="from" />
          <Across relations={into.filter(crosses)} plan={plan} side="from" />
          {readers.length > 0 && (
            <>
              <h3>Views that read it</h3>
              <Chips ids={readers} plan={plan} />
            </>
          )}
        </Section>
        <Section title="Points to" note={plural(pointsTo, "table")} count={pointsTo + anywhere.length}>
          <Links relations={out.filter((r) => !crosses(r))} plan={plan} side="to" />
          <Across relations={out.filter(crosses)} plan={plan} side="to" />
          {anywhere.map((c) => (
            <p key={c.id} className="anywhere">
              <strong>{c.id}</strong> points to a different table per row. {c.type} says which.
            </p>
          ))}
        </Section>
        <Section title="Reads from" note={plural(table.readsFrom?.length ?? 0, "table")} count={table.readsFrom?.length ?? 0}>
          <Chips ids={table.readsFrom} plan={plan} />
        </Section>
        <Section title="Columns" note={String(table.columns.length)} count={table.columns.length}>
          <Columns table={table} plan={plan} byColumn={byColumn} wanted={column} />
        </Section>
        {table.definition && (
          <Section title="Definition" closed>
            {/* biome-ignore lint: it scrolls sideways, so the keyboard has to reach it. */}
            <pre tabIndex={0} role="region" aria-label="Definition">
              {table.definition}
            </pre>
          </Section>
        )}
        <Code title="Indexes" items={table.indexes} />
        <Code title="Checks" items={table.checks} />
        <Code title="Triggers" items={table.triggers} />
      </div>
    </aside>
  );
}

/** Links to and from other databases: one line per reason, since the same column often recurs. */
function Across({ relations, plan, side }: { relations: Relation[]; plan: Plan; side: "from" | "to" }) {
  if (relations.length === 0) return null;
  const why = (r: Relation) => `${r.certainty === "likely" ? "Likely" : "Possible"}: ${r.evidence?.join("; ")}.`;
  return (
    <div className="across">
      <h3>{side === "from" ? "From other databases" : "In another database"}, where Postgres cannot check it</h3>
      <ul>
        {[...Map.groupBy(relations, why)].map(([reason, same]) => (
          <li key={reason} {...pointsAt({ table: same[0]?.[side === "from" ? "to" : "from"] ?? "", links: same.map((r) => `${linkName(r.fromColumns)}>${r.to}`) })}>
            <Chips ids={same.map((r) => r[side])} plan={plan} guess />
            <p className="why">{reason}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

const blocked = "is blocked"; // As the Go side writes it; Postgres's own default.

/** What deleting a row here does, in one line. The rows below only mention what differs from blocking. */
function DeleteRule({ relations, name }: { relations: Relation[]; name: string }) {
  const tables = (test: (r: Relation) => boolean) => new Set(relations.filter((r) => r.certainty === "declared" && test(r)).map((r) => r.from)).size;
  const stops = tables((r) => r.onDelete === blocked);
  const others = tables((r) => r.onDelete !== blocked);
  if (stops + others === 0) return null;
  return (
    <p className="rule">
      {stops > 0
        ? `Deleting a ${name} row is blocked while ${stops === 1 ? "1 of these tables points" : `${stops} of these tables point`} to it.`
        : `Nothing blocks deleting a ${name} row, but it changes rows in ${plural(others, "of these tables", "of these tables")}.`}
      {stops > 0 && others > 0 && ` It would also change rows in ${others} more.`}
    </p>
  );
}

const filterFrom = 15;
const firstLinks = 8;
const moreLinks = 40;

function Columns({ table, plan, byColumn, wanted: found }: { table: Table; plan: Plan; byColumn: Map<string, Relation>; wanted?: string }) {
  const [text, setText] = useState("");
  const row = useRef<HTMLLIElement>(null);
  const spot = useSpot();
  // Search led to this column, so bring it into view.
  // biome-ignore lint: a new column to find is what matters.
  useEffect(() => {
    setText("");
    row.current?.scrollIntoView({ block: "center" });
  }, [found, table]);
  const enums = new Map(plan.enums.map((e) => [e.name, e.values]));
  const wanted = text.trim().toLowerCase().replace(/\s+/g, "_");
  const shown = table.columns.filter((c) => c.name.toLowerCase().includes(wanted) || c.type.includes(wanted));
  return (
    <>
      {table.columns.length > filterFrom && (
        <input className="filter" type="text" aria-label="Filter columns" placeholder="Filter columns" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {shown.length === 0 && <p role="status">No column has “{text.trim()}” in its name or type.</p>}
      <ul className="columns">
        {shown.map((c) => {
          const r = byColumn.get(c.name);
          const to = r && plan.table.get(r.to);
          return (
            <li
              key={c.name}
              ref={c.name === found ? row : undefined}
              className={`${c.name === found ? "found" : ""} ${r && spot?.table === table.id && spot.column === c.name ? "spotted" : ""}`}
              {...(r ? pointsAt({ table: table.id, column: c.name }) : {})}
            >
              <div>
                <strong>
                  <Name>{c.name}</Name>
                </strong>
                {table.primaryKey.includes(c.name) && <KeyRound className="key" aria-label="Key" />}
                <span className="type">
                  {!c.nullable && table.kind === "table" && !table.primaryKey.includes(c.name) && <small>required</small>}
                  <code title={c.default ? `${c.type}, starts as ${c.default}` : c.type}>{shortType(c.type)}</code>
                </span>
              </div>
              {to && <Chip table={to} plan={plan} guess={r.certainty !== "declared"} />}
              {c.comment && <p>{c.comment}</p>}
              {c.enum && enums.has(c.enum) && <p>One of {enums.get(c.enum)?.join(", ")}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function CopyName({ name }: { name: string }) {
  const [done, copy] = useCopy();
  if (!canCopy) return null;
  return (
    <button
      type="button"
      className="icon"
      aria-label={done ? "Copied" : `Copy the name ${name}`}
      onClick={() => copy(name)}
    >
      {done ? <Check /> : <Copy />}
    </button>
  );
}

function Section({
  title,
  id,
  count,
  note,
  closed,
  children,
}: {
  title: string;
  id?: string;
  count?: number;
  note?: string; // The count in words.
  closed?: boolean;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <details open={!closed} id={id}>
      <summary>
        <ChevronRight aria-hidden="true" />
        <h2>{title}</h2>
        {(note ?? count) !== undefined && <span className="n">{note ?? count}</span>}
      </summary>
      {children}
    </details>
  );
}

function Chip({ table, plan, guess }: { table: Table; plan: Plan; guess?: boolean }) {
  return (
    <a className={`chip ${areaColor(plan, table.area)} ${guess ? "guess" : ""}`} href={tableHref(table.id)}>
      <Name>{label(table)}</Name><Outside table={table} plan={plan} />
    </a>
  );
}

function Chips({ ids = [], plan, guess }: { ids?: string[]; plan: Plan; guess?: boolean }) {
  return (
    <p className="chips">
      {ids.map((id) => {
        const t = plan.table.get(id);
        return t && <Chip key={id} table={t} plan={plan} guess={guess} />;
      })}
    </p>
  );
}

function Links({ relations, plan, side }: { relations: Relation[]; plan: Plan; side: "from" | "to" }) {
  // One line per table: users through author_id, assignee_id. Different reasons stay apart.
  const [text, setText] = useState("");
  const [most, setMost] = useState(firstLinks);
  const groups = [...Map.groupBy(relations, (r) => [r[side], r.certainty, r.evidence?.join(), r.onDelete].join("\n"))];
  const word = text.trim().toLowerCase().replace(/\s+/g, "_");
  const fitting = groups.filter(([key]) => key.split("\n")[0]?.toLowerCase().includes(word));
  const shown = fitting.slice(0, most);
  return (
    <>
    {groups.length > firstLinks && (
      <input className="filter" type="text" aria-label="Filter these tables" placeholder="Filter these tables" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
    )}
    {shown.length === 0 && <p role="status">None of these tables has “{text.trim()}” in its name.</p>}
    <ul className="relations">
      {shown.map(([key, same]) => {
        const r = same[0];
        if (!r) return null;
        const other = plan.table.get(r[side]);
        return (
          other && (
            <li key={key} {...pointsAt({ table: r.from, links: same.map((s) => `${linkName(s.fromColumns)}>${s.to}`) })}>
              <Chip table={other} plan={plan} guess={r.certainty !== "declared"} />
              <span>through {same.map((s) => s.fromColumns.join(" + ")).join(", ")}</span>
              {r.certainty !== "declared" && (
                <p className="why">
                  {r.certainty === "likely" ? "Likely" : "Possible"}, no foreign key: {r.evidence?.join("; ")}.
                </p>
              )}
              {r.certainty === "declared" && r.onDelete !== blocked && (
                <p>
                  Deleting the {plan.table.get(r.to)?.name} row {r.onDelete}.
                </p>
              )}
              {r.onUpdate && <p>Changing the key of the {plan.table.get(r.to)?.name} row {r.onUpdate}.</p>}
              {side === "to" && r.certainty === "declared" && <p>{same.map((s) => s.name && <code key={s.name}>{s.name}</code>)}</p>}
            </li>
          )
        );
      })}
    </ul>
    {fitting.length > shown.length && (
      <button type="button" className="show-more" onClick={() => setMost(most + moreLinks)}>
        Show {Math.min(moreLinks, fitting.length - shown.length)} more{fitting.length - shown.length > moreLinks ? ` of ${fitting.length - shown.length}` : ""}
      </button>
    )}
    </>
  );
}

function Code({ title, items }: { title: string; items: { name: string; definition: string }[] }) {
  return (
    <Section title={title} count={items.length} closed>
      <dl>
        {items.map((i) => (
          <div key={i.name}>
            <dt>{i.name}</dt>
            <dd>
              <code>{i.definition}</code>
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
