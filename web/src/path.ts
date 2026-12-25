import { type Certainty, type Plan, plural, type Relation, type Table } from "./data";

/** One join on the way from one table to the next. */
export interface Step {
  from: string;
  to: string;
  /** Whether a row of from points to a row of to, or the other way round. */
  up: boolean;
  relation: Relation;
  /** Other links between the same two tables, either way, such as assignee_id beside author_id. */
  others: Relation[];
}

export interface Path {
  steps: Step[];
  cost: number;
}

type Known = Pick<Plan, "relations" | "pointedBy" | "table">;

const most = 4; // Routes to offer,
const tries = 12; // and how many to look at to find them.
const worse = 4; // One that costs this much more than the best is not worth showing.
const doubt: Record<Certainty, number> = { declared: 0, likely: 0.5, possible: 2.2 }; // A longer route of real keys comes before a doubtful shortcut.

export const optional = (r: Relation, plan: Pick<Plan, "table">) =>
  plan.table.get(r.from)?.columns.some((c) => c.nullable && r.fromColumns.includes(c.name)) ?? false;

/** Every table's steps to its neighbours. */
function neighbours(plan: Known): Map<string, Step[]> {
  const pairs = Map.groupBy(
    plan.relations.filter((r) => r.from !== r.to),
    (r) => [r.from, r.to].sort().join("\n"), // Links both ways are two readings of one step.
  );
  const out = new Map<string, Step[]>();
  const add = (s: Step) => out.set(s.from, [...(out.get(s.from) ?? []), s]);
  for (const links of pairs.values()) {
    const [relation, ...others] = links.toSorted((a, b) => doubt[a.certainty] - doubt[b.certainty] || plainness(b) - plainness(a));
    if (!relation) continue;
    add({ from: relation.from, to: relation.to, up: true, relation, others });
    add({ from: relation.to, to: relation.from, up: false, relation, others });
  }
  return out;
}

/** customer_id is the obvious link to customers, before referred_by_customer_id. */
function plainness(r: Relation): number {
  const stem = (r.fromColumns[0] ?? "").replace(/_?id$/i, "");
  return (stem && r.to.includes(stem) ? 100 : 0) - r.fromColumns.join().length;
}

/**
 * What a step costs after the one before it. Two tables that point to the same third one are joined
 * by it only in the sense that both belong to it, and the more tables do, the less that means:
 * everything belongs to an organization. So a longer chain of real links comes before such a shortcut.
 */
function costOf(step: Step, before: Step | undefined, plan: Known, tables: number): number {
  let cost = 1.5 + doubt[step.relation.certainty];
  // Whatever kind of link it is: sparing links of one row invites detours that sneak past through one.
  if (before?.up && !step.up) {
    const uses = plan.pointedBy.get(step.from) ?? 0;
    // Many tables, or most of a small database.
    cost += 0.6 + Math.max(0.015 * Math.log2(1 + uses) ** 3, (7 * uses) / tables);
  }
  if (before && !before.up && step.up) cost += 0.3;
  if (optional(step.relation, plan)) cost += 0.4; // Every row has a required link; an optional one may lead nowhere.
  return cost + 0.8 / Math.sqrt(1 + (plan.pointedBy.get(step.to) ?? 0)); // The main tables before the obscure ones.
}

/** The cheapest way on from the end of a route, within a limit, without the given steps and tables. */
function cheapest(root: Step[], start: string, to: string, plan: Known, next: Map<string, Step[]>, noSteps: Set<string>, noTables: Set<string>, limit = Number.POSITIVE_INFINITY): Step[] | undefined {
  interface Seen {
    step?: Step;
    before?: Seen;
    cost: number;
  }
  // The same table is reached twice, by going up and by going down, since the next step costs differently.
  const key = (s: Step | undefined, at: string) => `${at}\n${s ? s.up : ""}`;
  const last = root.at(-1);
  const open = new Map<string, Seen>([[key(last, start), { step: last, cost: 0 }]]);
  const done = new Set<string>();
  while (open.size > 0) {
    let k = "";
    let at: Seen | undefined;
    for (const [id, s] of open) if (!at || s.cost < at.cost) [k, at] = [id, s];
    if (!at) return undefined;
    open.delete(k);
    done.add(k);
    const here = at.before || at.step !== last ? (at.step?.to ?? start) : start;
    if (here === to) {
      const steps: Step[] = [];
      for (let s: Seen | undefined = at; s?.before; s = s.before) if (s.step) steps.unshift(s.step);
      return steps;
    }
    for (const step of next.get(here) ?? []) {
      const id = key(step, step.to);
      if (done.has(id) || noTables.has(step.to) || (here === start && noSteps.has(step.to)) || visits(at, step.to, start)) continue;
      const cost = at.cost + costOf(step, at.step, plan, next.size);
      if (cost > limit) continue;
      const known = open.get(id);
      if (!known || cost < known.cost) open.set(id, { step, before: at, cost });
    }
  }
  return undefined;

  function visits(s: Seen | undefined, table: string, from: string): boolean {
    if (table === from) return true;
    for (let one = s; one?.before; one = one.before) if (one.step?.to === table) return true;
    return false;
  }
}

const total = (steps: Step[], plan: Known, tables: number) => steps.reduce((sum, s, i) => sum + costOf(s, steps[i - 1], plan, tables), 0);
const tablesOf = (steps: Step[]) => steps.map((s) => s.to).join("\n");

/** The best few routes between two tables, most meaningful first (Yen's algorithm). */
export function findPaths(from: string, to: string, plan: Known): Path[] {
  if (from === to) return [];
  const next = neighbours(plan);
  const first = cheapest([], from, to, plan, next, new Set(), new Set());
  if (!first) return [];
  const cost = total(first, plan, next.size);
  // Beside a real chain, one that only pairs rows of the same owner is noise.
  const chained = pairings(first).length === 0;
  const fits = (p: Path) => p.cost <= cost + worse && !(chained && pairings(p.steps).length > 0);
  const paths: Path[] = [{ steps: first, cost }];
  const found = [first];
  const waiting = new Map<string, Path>();
  while (paths.length < most && found.length < tries) {
    const last = found.at(-1) ?? [];
    last.forEach((_, i) => {
      const root = last.slice(0, i);
      const start = root.at(-1)?.to ?? from;
      const same = found.filter((f) => tablesOf(f.slice(0, i)) === tablesOf(root));
      const rest = cheapest(root, start, to, plan, next, new Set(same.map((f) => f[i]?.to ?? "")), new Set([from, ...root.slice(0, -1).map((s) => s.to)]), cost + worse - total(root, plan, next.size));
      if (!rest) return;
      const steps = [...root, ...rest];
      waiting.set(tablesOf(steps), { steps, cost: total(steps, plan, next.size) });
    });
    for (const f of found) waiting.delete(tablesOf(f));
    const best = [...waiting.values()].sort((a, b) => a.cost - b.cost || a.steps.length - b.steps.length)[0];
    if (!best || best.cost > cost + worse) break; // The rest cost even more.
    waiting.delete(tablesOf(best.steps));
    found.push(best.steps);
    if (fits(best)) paths.push(best);
  }
  return paths;
}

/** Every table some chain of links joins to this one. */
export function reachable(from: string, plan: Known): Set<string> {
  const next = neighbours(plan);
  const seen = new Set([from]);
  const todo = [from];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    for (const s of next.get(id) ?? []) {
      if (!seen.has(s.to)) {
        seen.add(s.to);
        todo.push(s.to);
      }
    }
  }
  seen.delete(from);
  return seen;
}

/**
 * Where a route goes up to a shared table and down again, it pairs every row on one side with every
 * row on the other, and sums over the result count things more than once. That takes a link of many
 * rows on both sides; steps of at most one row before or after them change nothing.
 */
export function pairings(steps: Step[]): { left: string; shared: string; right: string }[] {
  return steps.flatMap((turn, i) => {
    if (turn.up || !steps[i - 1]?.up) return [];
    let start = i - 1;
    while (steps[start - 1]?.up) start--;
    let end = i;
    while (steps[end + 1] && !steps[end + 1]?.up) end++;
    const many = (part: Step[]) => part.some((s) => !s.relation.oneToOne);
    const [left, right] = [steps[start], steps[end]];
    return left && right && many(steps.slice(start, i)) && many(steps.slice(i, end + 1)) ? [{ left: left.from, shared: turn.from, right: right.to }] : [];
  });
}

/** Words Postgres does not take as a bare table or column name. */
const reserved = new Set(
  `all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation column concurrently
  constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp current_user default
  deferrable desc distinct do else end except false fetch for foreign freeze from full grant group having ilike in initially inner
  intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset on only or
  order outer overlaps placing primary references returning right select session_user similar some symmetric system_user table
  tablesample then to trailing true union unique user using variadic verbose when where window with`.split(/\s+/),
);

const quote = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) && !reserved.has(name) ? name : `"${name.replaceAll('"', '""')}"`);

/** The tables of one query: its from and joins, and the name each table goes by in it. */
function joined(start: string, steps: Step[], table: Map<string, Table>): { ref: (id: string) => string; lines: string[] } {
  const ids = [start, ...steps.map((s) => s.to)];
  const tables = ids.flatMap((id) => table.get(id) ?? []);
  const alone = (t: Table) => tables.filter((o) => o.name === t.name).length === 1;
  // Two schemas can both have an orders table, so those get their schema in an alias, which in turn
  // must not be the name of another table here.
  const taken = new Set(tables.filter(alone).map((t) => t.name));
  const alias = new Map<string, string>();
  for (const t of tables) {
    if (alone(t)) continue;
    let name = `${t.schema}_${t.name}`;
    while (taken.has(name)) name += "_";
    taken.add(name);
    alias.set(t.id, name);
  }
  const ref = (id: string) => quote(alias.get(id) ?? table.get(id)?.name ?? id);
  const full = (id: string) => {
    const t = table.get(id);
    if (!t) return quote(id);
    const name = t.schema === "public" ? quote(t.name) : `${quote(t.schema)}.${quote(t.name)}`;
    return alone(t) ? name : `${name} as ${ref(id)}`;
  };
  const joins = steps.map(({ to, relation: r }) => {
    const on = r.fromColumns.map((c, i) => `${ref(r.to)}.${quote(r.toColumns[i] ?? "")} = ${ref(r.from)}.${quote(c)}`).join("\n  and ");
    return `join ${full(to)}\n  on ${on}${r.certainty === "declared" ? "" : " -- a guess: no foreign key says so"}`;
  });
  return { ref, lines: [`from ${full(start)}`, ...joins] };
}

/** Whether a step leads into another database, where Postgres cannot join. */
export const crosses = (s: Step, table: Map<string, Table>) => table.get(s.from)?.database !== table.get(s.to)?.database;

export const lengthOf = (steps: Step[], table: Map<string, Table>) => plural(steps.length, steps.some((s) => crosses(s, table)) ? "step" : "join");

/** The join that follows a route. */
export function toSql(steps: Step[], table: Map<string, Table>): string {
  const database = (id: string) => table.get(id)?.database;
  // Postgres cannot join across databases, so each gets a query of its own.
  const parts: { start: string; steps: Step[]; came?: Step; leaves?: Step }[] = [];
  let part: (typeof parts)[number] | undefined;
  for (const s of steps) {
    if (!part) parts.push((part = { start: s.from, steps: [] }));
    if (!crosses(s, table)) {
      part.steps.push(s);
      continue;
    }
    part.leaves = s;
    parts.push((part = { start: s.to, steps: [], came: s }));
  }
  const queries = parts.map(({ start, steps, came, leaves }) => {
    const { ref, lines } = joined(start, steps, table);
    const near = leaves && (leaves.up ? leaves.relation.fromColumns : leaves.relation.toColumns)[0];
    const far = came && (came.up ? came.relation.toColumns : came.relation.fromColumns)[0];
    return [
      ...(came && came.relation.certainty !== "declared" ? ["-- a guess: no foreign key says that these values match"] : []),
      leaves && near ? `select distinct ${ref(leaves.from)}.${quote(near)}` : "select *",
      ...lines,
      ...(far ? [`where ${ref(start)}.${quote(far)} in (...)`] : []),
    ].join("\n");
  });
  if (queries.length < 2) return queries[0] ?? "";
  return queries.map((sql, i) => `-- ${i + 1}. In ${database(parts[i]?.start ?? "")}${i > 0 ? `, with the values from ${i}` : ""}\n${sql};`).join("\n\n");
}
