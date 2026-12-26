import { KeyRound, Link2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { areaColor } from "./color";
import { counted, isView, label, outsideOf, type Plan, plural, rowCount, type Table, isGuess } from "./data";
import type { Route } from "./route";

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What the reader is pointing at when they press ?, else what the page is about. */
interface Subject {
  table?: string;
  area?: string;
  page?: "look" | "changes";
  database?: string;
}

function subjectOf(route: Route): Subject {
  const under = [...document.querySelectorAll<HTMLElement>("[data-table]:hover, [data-area]:hover, [data-database]:hover")].at(-1)?.dataset;
  if (under?.table) return { table: under.table };
  if (under?.area) return { area: under.area, database: document.querySelector<HTMLElement>("[data-database]:hover")?.dataset.database };
  if (under?.database) return { database: under.database };
  if (route.at === "table" || route.at === "path") return { table: route.id };
  if (route.at === "area") return { area: route.id, table: route.table };
  if (route.at === "look" || route.at === "changes") return { page: route.at };
  return {};
}

function names(plan: Plan, ids: Iterable<string>, most: number): string[] {
  return [...new Set(ids)]
    .sort((a, b) => (plan.pointedBy.get(b) ?? 0) - (plan.pointedBy.get(a) ?? 0) || a.localeCompare(b))
    .slice(0, most)
    .flatMap((id) => plan.table.get(id) ?? [])
    .map(label);
}

function AboutTable({ table, plan }: { table: Table; plan: Plan }) {
  const users = (plan.in.get(table.id) ?? []).map((r) => r.from).filter((id) => id !== table.id);
  const to = (plan.out.get(table.id) ?? []).map((r) => r.to).filter((id) => id !== table.id);
  const n = plan.pointedBy.get(table.id) ?? 0;
  const rows = rowCount(plan.stats[table.id]);
  const guesses = (plan.out.get(table.id) ?? []).filter(isGuess).length;
  return (
    <>
      <h2 tabIndex={-1}>{label(table)}</h2>
      {table.comment && <p>{table.comment}</p>}
      <p>
        {isView(table) ? "A view: a saved query that looks like a table" : "A table"} in {outsideOf(table, plan) ?? plan.area.get(table.area)?.name}, with{" "}
        {plural(table.columns.length, "column")}
        {!isView(table) && rows ? ` and ${rows}` : ""}.
      </p>
      {n > 0 ? (
        <p>
          {plural(n, "other table")} {n === 1 ? "points" : "point"} to it, such as {list(names(plan, users, 3))}. Changing or deleting a row here can
          affect them.
        </p>
      ) : (
        <p>
          {plan.factsOnly
            ? "No foreign key or confirmed link points to it. Guesses are hidden, so other tables may still depend on its rows."
            : "No other table points to it, so other tables do not depend on its rows."}
        </p>
      )}
      {to.length > 0 && <p>Each of its rows can point to {list(names(plan, to, 4))}{new Set(to).size > 4 ? " and more" : ""}.</p>}
      {table.readsFrom && <p>It reads from {list(names(plan, table.readsFrom, 4))}{table.readsFrom.length > 4 ? " and more" : ""}.</p>}
      {guesses > 0 && <p>{plural(guesses, "of its links is a guess", "of its links are guesses")}. The panel says why.</p>}
    </>
  );
}

function AboutArea({ id, plan }: { id: string; plan: Plan }) {
  const area = plan.area.get(id);
  if (!area) return null;
  const near = [...(plan.areaLinks.get(id) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const main = area.tables.filter((t) => plan.pointedBy.has(t)).slice(0, 3);
  return (
    <>
      <h2 tabIndex={-1}>{area.name}</h2>
      <p>
        {plan.unit === "schema"
          ? `A schema of this database: a named folder its authors put ${counted(plan, area.tables)} in.`
          : `An area of ${counted(plan, area.tables)}. groundplan put them together because they link to each other or have similar names.`}
      </p>
      {main.length > 0 && <p>Its most used tables are {list(names(plan, main, 3))}. Start with those.</p>}
      {near.length > 0 && <p>It is linked most to {list(near.map(([a]) => plan.area.get(a)?.name ?? a))}.</p>}
    </>
  );
}

function AboutFindings() {
  return (
    <>
      <h2 tabIndex={-1}>Worth a look</h2>
      <p>
        groundplan compared the keys and indexes of every table, and lists the ones most databases avoid. It cannot see why something was built
        that way, so take each one as a question for the team, not as an error.
      </p>
      <p>The largest tables come first, going by the row counts of the database this map was made from.</p>
    </>
  );
}

function AboutChanges() {
  return (
    <>
      <h2 tabIndex={-1}>What changed</h2>
      <p>
        Every groundplan build compares the database with the map it replaces, and adds a day here when the structure is different. What was tried
        and taken back on the same day is left out.
      </p>
      <p>A table or column that was renamed shows as one that is gone and one that is new.</p>
    </>
  );
}

/** One database of several, and who relies on whom. */
function AboutDatabase({ name, plan }: { name: string; plan: Plan }) {
  const to = plan.bridges.filter((b) => b.from === name).map((b) => b.to);
  const from = plan.bridges.filter((b) => b.to === name).map((b) => b.from);
  return (
    <>
      <h2 tabIndex={-1}>{name}</h2>
      <p>A database on this server, with {counted(plan, [...plan.table.values()].filter((t) => t.database === name).map((t) => t.id))}.</p>
      {to.length > 0 && <p>Its rows point to rows in {list(to)}.</p>}
      {from.length > 0 && <p>Rows in {list(from)} point to its rows, so deleting one here can leave them pointing at nothing.</p>}
    </>
  );
}

function AboutDatabases({ plan }: { plan: Plan }) {
  return (
    <>
      <h2 tabIndex={-1}>{plural(plan.areas.length, "database")} on one server</h2>
      <p>Each box is a database, with the groups of tables in it. Click its name to go in, or a group to go straight there.</p>
      <p>
        A line says that one relies on another, and through which columns. Postgres cannot declare such links: a dashed one is groundplan's guess from names and
        types, and a solid one was confirmed by your team. Click a line's label to see every table involved, and why.
      </p>
    </>
  );
}

function AboutMap({ plan }: { plan: Plan }) {
  if (plan.unit === "database") return <AboutDatabases plan={plan} />;
  const start = plan.startHere.slice(0, 3).map((s) => s.table);
  return (
    <>
      <h2 tabIndex={-1}>The {plan.database} database</h2>
      <p>
        Each tile is {plan.unit === "schema" ? "a schema, a named folder of tables" : "an area, a group of tables that belong together"}. Each small
        square in it is one table.
      </p>
      {start.length > 0 && <p>Most of the database depends on {list(names(plan, start, 3))}, so they are a good place to start.</p>}
    </>
  );
}

const marks: { mark: ReactNode; text: string }[] = [
  { mark: <i className="square strong" />, text: "A table. The stronger the square, the more tables depend on it." },
  {
    mark: (
      <svg viewBox="0 0 44 14" className="mark-line">
        <path d="M2 7H42M2 2L11 7L2 12M36 2V12" />
      </svg>
    ),
    text: "A foreign key: many rows on the forked side point to one row on the barred side.",
  },
  {
    mark: (
      <svg viewBox="0 0 44 14" className="mark-line guess">
        <path d="M2 7H42" strokeDasharray="6 5" />
      </svg>
    ),
    text: "A link groundplan guessed. The database does not declare it, so check the reason given. Someone who knows can answer it in groundplan.json.",
  },
  {
    mark: (
      <svg viewBox="0 0 44 14" className="mark-line">
        <path d="M2 7H42" strokeDasharray="1 5" strokeLinecap="round" />
      </svg>
    ),
    text: "A view reads that table.",
  },
  { mark: <KeyRound />, text: "The primary key: the column that identifies each row." },
  { mark: <Link2 />, text: "A column that points to another table." },
];

const keys: [string[], string][] = [
  [["/"], "Find a table or column"],
  [["?"], "Explain what you are pointing at, or this page"],
  [["P"], "Find the path from the open table to another"],
  [["Esc"], "Go back up a level"],
  [["Scroll"], "Move around"],
  [["Pinch", "Ctrl scroll"], "Zoom. Keep going to enter an area, or to leave it"],
  [["Drag a table"], "Move it; its lines follow"],
  [["+", "−", "0"], "Zoom in, zoom out, show everything"],
];

export function Help({ plan, route }: { plan: Plan; route: Route }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [subject, setSubject] = useState<Subject>({});
  const show = (s: Subject) => {
    flushSync(() => setSubject(s)); // The heading has to be there before focus goes to it.
    dialog.current?.showModal();
    dialog.current?.querySelector("h2")?.focus(); // Start at the explanation, not the close button.
    dialog.current?.scrollTo(0, 0);
  };
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || (e.target as Element | null)?.closest?.("input, textarea, [contenteditable]")) return;
      if (dialog.current?.open) dialog.current.close();
      else if (!document.querySelector("dialog[open]")) show(subjectOf(route));
      e.preventDefault();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  });
  const table = subject.table ? plan.table.get(subject.table) : undefined;
  // On the map of all databases, a group in a box or a row of the sidebar is about its database.
  const database = subject.database ?? (plan.unit === "database" && subject.area ? plan.area.get(subject.area)?.name : undefined);
  return (
    <>
      <button type="button" className="ask" onClick={() => show(subjectOf(route))}>
        <span>What is this?</span>
        <kbd>?</kbd>
      </button>
      {/* biome-ignore lint: a click on the backdrop closes it; Escape does the same from the keyboard. */}
      <dialog ref={dialog} className="help" aria-label="Help" onClick={(e) => e.target === dialog.current && dialog.current.close()}>
        <div>
          <button type="button" className="icon" aria-label="Close help" onClick={() => dialog.current?.close()}>
            <X />
          </button>
          <section className={`about ${areaColor(plan, table?.area ?? subject.area)}`}>
            {database !== undefined ? <AboutDatabase name={database} plan={plan} /> : table ? <AboutTable table={table} plan={plan} /> : subject.area ? <AboutArea id={subject.area} plan={plan} /> : subject.page === "look" ? <AboutFindings /> : subject.page === "changes" ? <AboutChanges /> : <AboutMap plan={plan} />}
          </section>
          <section>
            <h3>What the marks mean</h3>
            <ul className="marks">
              {marks.map((m) => (
                <li key={m.text}>
                  <span aria-hidden="true">{m.mark}</span>
                  {m.text}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Getting around</h3>
            <ul className="keys">
              {keys.map(([k, what]) => (
                <li key={what}>
                  <span>
                    {k.map((one) => (
                      <kbd key={one}>{one}</kbd>
                    ))}
                  </span>
                  {what}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Where this comes from</h3>
            <p>
              groundplan read the structure of the database in a read-only transaction. It never reads the rows. Postgres's own tables and those
              added by extensions are left out, and a partitioned table is shown once.
            </p>
            <p>
              It is <a href="licences.txt">built with other people's work</a>.
            </p>
          </section>
        </div>
      </dialog>
    </>
  );
}
