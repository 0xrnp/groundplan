import { ArrowLeftRight, Check, ChevronUp, Copy, X } from "lucide-react";
import { useMemo } from "react";
import { areaColor } from "./color";
import { canCopy, useCopy } from "./copy";
import { label, type Plan, pointsAnywhere, type Table, whyOf, isGuess } from "./data";
import { Name } from "./name";
import { crosses, lengthOf, optional, type Path, pairings, type Step, toSql } from "./path";
import { pathHref, tableHref } from "./route";
import { linkName, pointsAt } from "./spot";

/** What a step means for the rows, in words. */
function meaning({ from, to, up, relation }: Step, plan: Plan): string {
  const name = (id: string) => plan.table.get(id)?.name ?? id;
  if (up) return `Each ${name(from)} row points to ${optional(relation, plan) ? "one or no" : "one"} ${name(to)} row.`;
  return relation.oneToOne ? `One ${name(from)} row has at most one ${name(to)} row.` : `One ${name(from)} row can have many ${name(to)} rows.`;
}

/** The tables between the two ends, which is what tells one route from another. */
function through(path: Path, plan: Plan): string {
  const between = path.steps.slice(0, -1).flatMap((s) => plan.table.get(s.to) ?? []);
  return between.length === 0 ? "Directly" : `Through ${between.map(label).join(", ")}`;
}

export function PathPanel({
  from,
  to,
  paths,
  chosen,
  plan,
  open,
  setOpen,
}: {
  from: Table;
  to: Table;
  paths: Path[];
  chosen: number;
  plan: Plan;
  open: boolean; // Only matters on a phone, as for a table's panel.
  setOpen: (open: boolean) => void;
}) {
  const path = paths[chosen];
  const sql = useMemo(() => (path ? toSql(path.steps, plan.table) : ""), [path, plan]);
  const [copied, copy] = useCopy();
  if (!path) return null;
  const pairs = pairings(path.steps);
  const crossesInto = (s: Step) => crosses(s, plan.table);
  const name = (id: string) => plan.table.get(id)?.name ?? id;
  // A row that names its own target may join the two directly, and no list of keys can tell.
  const anywhere = [from, to].flatMap((t) => pointsAnywhere(t).map((c) => `${label(t)}.${c.id}`));
  return (
    <aside className={`drawer ${open ? "open" : ""}`} aria-label={`From ${label(from)} to ${label(to)}`}>
      <header>
        <div>
          <p className="kind">Path</p>
          <h1 tabIndex={-1} data-arrive>
            <Name>{label(from)}</Name> to <Name>{label(to)}</Name>
          </h1>
        </div>
        <button type="button" className="icon unfold" aria-expanded={open} aria-label="Details" onClick={() => setOpen(!open)}>
          <ChevronUp />
        </button>
        <a className="icon" href={pathHref(to.id, from.id)} aria-label="Start from the other end">
          <ArrowLeftRight />
        </a>
        <a className="icon" href={tableHref(from.id)} aria-label="Close the path">
          <X />
        </a>
      </header>
      <div className="body">
        {paths.length > 1 && (
          <nav className="routes" aria-label="Routes">
            {paths.map((p, i) => (
              <a key={through(p, plan)} href={pathHref(from.id, to.id, i)} aria-current={i === chosen ? "page" : undefined}>
                <strong>{through(p, plan)}</strong>
                <small>{lengthOf(p.steps, plan.table)}</small>
              </a>
            ))}
          </nav>
        )}
        {pairs.map((p) => (
          <p key={p.shared + p.right} className="caution">
            This pairs every {name(p.left)} row with every {name(p.right)} row of the same {name(p.shared)} row, so sums over it count things more than once.
          </p>
        ))}
        {anywhere.length > 0 && !paths.some((p) => p.steps.length === 1) && (
          <p className="caution">{anywhere.join(" and ")} can point to different tables, so there may be a more direct link that no key shows.</p>
        )}
        {path.steps.some(crossesInto) && (
          <p className="caution">This path goes from one database to another. Postgres cannot join across them, so it takes one query in each.</p>
        )}
        <div className="sql">
          {canCopy && (
            <button type="button" onClick={() => copy(sql)}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? "Copied" : "Copy SQL"}
            </button>
          )}
          {/* biome-ignore lint: it scrolls sideways, so the keyboard has to reach it. */}
          <pre tabIndex={0} role="region" aria-label="SQL">
            {sql}
          </pre>
        </div>
        <ol className="steps">
          {path.steps.map((s) => (
            <li key={s.to} {...pointsAt({ table: s.relation.from, links: [`${linkName(s.relation.fromColumns)}>${s.relation.to}`] })}>
              <p>
                <a className={`chip ${areaColor(plan, plan.table.get(s.to)?.area)}`} href={tableHref(s.to)}>
                  <Name>{name(s.to)}</Name>
                  {crossesInto(s) && <small className="outside-of">{plan.table.get(s.to)?.database}</small>}
                </a>{" "}
                <span>
                  through {name(s.relation.from)}.{s.relation.fromColumns.join(" + ")}
                </span>
              </p>
              <p>{meaning(s, plan)}</p>
              {s.relation.certainty !== "declared" && <p className={isGuess(s.relation) ? "why" : "why sure"}>{whyOf(s.relation)}</p>}
              {s.others.length > 0 && (
                <p>
                  Also linked through {s.others.map((o) => `${name(o.from)}.${o.fromColumns.join(" + ")}`).join(", ")}, which means something else.
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}
