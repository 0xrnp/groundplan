import { useState } from "react";
import { type Change, databaseIn, dayOf, type Edit, type Plan, plural } from "./data";
import { TableChip } from "./look";
import { Name } from "./name";
import { plainly, unschemed } from "./plainly";
import { tableHref } from "./route";

const firstDays = 10;
const firstTables = 12;

/** What each build found different from the one before, newest first. */
export function Changed({ plan }: { plan: Plan }) {
  const [days, setDays] = useState(firstDays);
  return (
    <>
      <header className="title">
        <h1 tabIndex={-1} data-arrive>
          What changed
        </h1>
        <p>
          {plan.changes.length > 0
            ? "What each build of this map found different in the structure, newest first."
            : "Nothing yet. groundplan build compares the database with the map already in its folder, so the history starts with the second build."}
        </p>
      </header>
      <div className="look">
        {plan.changes.slice(0, days).map((c) => (
          <Day key={c.date} change={c} plan={plan} />
        ))}
        {plan.changes.length > days && (
          <button type="button" className="show-more" onClick={() => setDays(days + firstDays)}>
            Show earlier changes
          </button>
        )}
      </div>
    </>
  );
}

const isNew = (e: Edit) => !e.part && !e.was;
const isGone = (e: Edit) => !e.part && !e.now;

function Day({ change, plan }: { change: Change; plan: Plan }) {
  const [all, setAll] = useState(false);
  const added = change.edits.filter(isNew);
  const gone = change.edits.filter(isGone);
  const rest = [...Map.groupBy(change.edits.filter((e) => !isNew(e) && !isGone(e)), (e) => e.of)];
  // What rows are made of comes before how they are found.
  const inner = (edits: Edit[]) => (edits.every((e) => e.part === "index") ? 1 : 0);
  const changed = rest.toSorted(([, a], [, b]) => inner(a) - inner(b));
  const counts = [added.length > 0 && `${added.length} new`, gone.length > 0 && `${gone.length} gone`, changed.length > 0 && `${changed.length} changed`];
  return (
    <section>
      <h2>
        {dayOf(change.date)} <small>{counts.filter(Boolean).join(", ")}</small>
      </h2>
      <ul>
        {[
          { title: "New", edits: added },
          { title: "Gone", edits: gone },
        ].map(
          ({ title, edits }) =>
            edits.length > 0 && (
              <li key={title}>
                <strong>{title}</strong>
                <div className="chips">
                  {edits.map((e) => (
                    <Thing key={e.of} id={e.of} plan={plan} kind={e.now ?? e.was} />
                  ))}
                </div>
              </li>
            ),
        )}
        {changed.slice(0, all ? undefined : firstTables).map(([id, edits]) => (
          <li key={id} data-table={plan.table.has(id) ? id : undefined}>
            <Thing id={id} plan={plan} kind={edits.some((e) => e.part === "value") ? "enum" : undefined} />
            <Edits edits={edits} plan={plan} />
          </li>
        ))}
      </ul>
      {changed.length > firstTables && (
        <button type="button" className="show-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${plural(changed.length - firstTables, "more table")}`}
        </button>
      )}
    </section>
  );
}

/** A table that is still there leads to its page. Others, and enums, are just a name. */
function Thing({ id, plan, kind }: { id: string; plan: Plan; kind?: string }) {
  const table = plan.table.get(id);
  if (table) return <TableChip table={table} plan={plan} />;
  // On a map of several databases, the ID starts with the database.
  const database = databaseIn(id, plan.databases);
  return (
    <span className="thing">
      {kind && kind !== "table" && <small>{kind} </small>}
      <Name>{unschemed(database === undefined ? id : id.slice(database.length + 1))}</Name>
      {database !== undefined && plan.within === undefined && <small className="outside-of">{database}</small>}
    </span>
  );
}

const signs = { new: "+", gone: "−", changed: "~" };

export function Edits({ edits, plan }: { edits: Edit[]; plan: Plan }) {
  return (
    <ul className="edits">
      {edits.map((e) => {
        const how = !e.was ? "new" : !e.now ? "gone" : "changed";
        const known = e.part === "column" && plan.table.get(e.of)?.columns.some((c) => c.name === e.name);
        const name = e.name && <Name>{e.name}</Name>;
        return (
          <li key={`${e.part} ${e.name}`}>
            <span role="img" aria-label={how}>
              {signs[how]}
            </span>
            <p>
              {e.part === "query" ? "its query" : e.part !== "column" && (e.part ?? "")} {known ? <a className="column" href={tableHref(e.of, e.name)}>{name}</a> : <strong>{name}</strong>}{" "}
              <What edit={e} />
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function What({ edit: { part, was, now } }: { edit: Edit }) {
  if (!part) return !was ? "added to the database" : !now ? "gone from the database" : was === now ? "dropped and made again" : `was a ${was}, now a ${now}`;
  if (part === "query" || part === "value") return null; // Its text is only a mark that it changed.
  const brief = (s: string) => plainly(part === "index" ? s.replace("btree ", "") : part === "check" ? s.replace(/^CHECK /, "") : s);
  // Shortened, unless what is left out is the difference.
  const whole = was && now && brief(was) === brief(now);
  const text = (s: string) => (part === "foreign key" ? unschemed(s) : <Code text={whole ? s : brief(s)} />);
  if (!was || !now) return text(now ?? was ?? "");
  return (
    <>
      was {text(was)}, now {text(now)}
    </>
  );
}

const short = 110;

function Code({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (text.length <= short * 1.3) return <code>{text}</code>;
  return (
    <>
      <code>{open ? text : `${text.slice(0, short).trimEnd()}…`}</code>{" "}
      <button type="button" className="show-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "less" : "more"}
      </button>
    </>
  );
}
