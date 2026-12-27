/** The shape of data/schema.json and data/stats.json; internal/model/model.go is the source. */
/** "confirmed" is a link no foreign key declares, which the team says is right. */
export type Certainty = "declared" | "confirmed" | "likely" | "possible";

export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  default?: string;
  generated?: boolean;
  enum?: string;
  comment?: string;
}

export interface Table {
  id: string;
  schema: string;
  name: string;
  kind: "table" | "view" | "materialized view" | "foreign table";
  comment?: string;
  area: string;
  database?: string; // On a map of several.
  partitioned?: boolean;
  rowSecurity?: boolean;
  definition?: string;
  primaryKey: string[];
  columns: Column[];
  indexes: { name: string; columns: string[]; unique?: boolean; partial?: boolean; definition: string }[];
  checks: { name: string; definition: string }[];
  triggers: { name: string; function: string; definition: string }[];
  readsFrom?: string[];
}

export interface Relation {
  from: string;
  fromColumns: string[];
  to: string;
  toColumns: string[];
  certainty: Certainty;
  evidence?: string[];
  oneToOne?: boolean;
  name?: string;
  onDelete?: string;
  onUpdate?: string;
}

export const isGuess = (r: Relation) => r.certainty === "likely" || r.certainty === "possible";

/** For a list where it is already said that these are links no foreign key declares. */
export const briefWhy = (r: Relation) => (isGuess(r) ? `${r.certainty === "likely" ? "Likely" : "Possible"}: ${r.evidence?.join("; ")}.` : "Confirmed by your team.");

/** Why a link that no foreign key declares is on the map. */
export const whyOf = (r: Relation) =>
  isGuess(r) ? `${r.certainty === "likely" ? "Likely" : "Possible"}, no foreign key: ${r.evidence?.join("; ")}.` : "No foreign key; your team confirmed it.";

export type FindingKind = "no-primary-key" | "unindexed-foreign-key" | "redundant-index";

/** Something about a table that is worth a second look. */
export interface Finding {
  kind: FindingKind;
  table: string;
  columns?: string[];
  to?: string;
  index?: string;
  coveredBy?: string;
}

/** One thing that is new, gone or different; it has no "was" when it is new, no "now" when it is gone. */
export interface Edit {
  of: string; // The table, view or enum.
  part?: string; // What in it, such as a column; nothing for the whole of it.
  name?: string;
  was?: string;
  now?: string;
}

export interface Change {
  date: string; // 2026-12-24
  edits: Edit[];
}

export interface Area {
  id: string;
  name: string;
  tables: string[];
  database?: string; // On a map of several.
  note?: string; // What the team wrote about it.
}

export interface Schema {
  version: number;
  database: string;
  databases?: string[]; // When the map covers several.
  noGuesses?: boolean; // Guessing was turned off when the map was made.
  canSave?: boolean; // The page can write answers to the team's file.
  factsOnly?: boolean; // The page's own: guesses are hidden, so an absent link proves nothing.
  areas: Area[];
  startHere: { table: string; reason: string }[];
  tables: Table[];
  relations: Relation[];
  enums: { name: string; values: string[] }[];
  findings: Finding[];
}

export interface TableStat {
  rows: number;
  bytes: number;
  partitions?: number;
}

/** The schema with the lookups every screen needs. */
export interface Plan extends Schema {
  /** What its groups are: areas worked out from the links, the database's own schemas, or whole databases. */
  unit: Grouping | "database";
  /** On a map of several, the database being looked at. Tables of the others are known, but not listed. */
  within?: string;
  /** Links from one database to another, which no foreign key can declare. */
  bridges: Bridge[];
  /** How many Postgres schemas hold tables. */
  schemas: number;
  table: Map<string, Table>;
  area: Map<string, Area>;
  /** Relations that leave a table, and those that arrive at it. */
  out: Map<string, Relation[]>;
  in: Map<string, Relation[]>;
  /** The views that read a table. */
  readBy: Map<string, string[]>;
  /** How many different tables point to a table. */
  pointedBy: Map<string, number>;
  /** Links between two areas: areaLinks.get(a)?.get(b) counts both directions. */
  areaLinks: Map<string, Map<string, number>>;
  stats: Record<string, TableStat>;
  /** What builds found different, newest first. */
  changes: Change[];
}

/** Every link from one database to another. */
export interface Bridge {
  from: string;
  to: string;
  links: Relation[];
}

export type Grouping = "area" | "schema";

const supported = 1;

async function read<T>(file: string): Promise<T> {
  const res = await fetch(`data/${file}`);
  if (!res.ok) throw new Error(`${file} answered ${res.status}`);
  return (await res.json()) as T;
}

/** The same tables, grouped both ways, and on a map of several databases also by database. */
/** The two ways a database's tables can be grouped. */
export type Groupings = Record<Grouping, Plan>;

export type Plans = Groupings & {
  databases?: Plan;
  /** How many links are guesses, and the same map without them. */
  guesses: number;
  facts?: Plans;
};

/** The files as they were read. */
export interface Loaded {
  schema: Schema;
  stats: Record<string, TableStat>;
  changes: Change[];
  plans: Plans;
}

export async function load(): Promise<Loaded> {
  const [schema, stats, changes] = await Promise.all([
    read<Schema>("schema.json"),
    // Sizes are extra: the map is complete without them.
    read<{ tables: Record<string, TableStat> }>("stats.json").catch(() => ({ tables: {} })),
    read<Change[]>("changes.json").catch(() => []),
  ]);
  if (schema.version > supported) {
    throw new Error(`schema.json is format ${schema.version}, and this page reads up to ${supported}`);
  }
  schema.findings ??= []; // A folder written before there were any.
  if (schema.noGuesses) schema.factsOnly = true;
  // Made here, so that a file with something missing in it is an error that the page can show.
  return { schema, stats: stats.tables, changes, plans: plansFrom(schema, stats.tables, changes) };
}

/** What a reader said about a guess on a page that cannot save it. */
export interface Tried {
  guess: Relation;
  right: boolean;
}

export const sameLink = (a: Relation, b: Relation) => a.from === b.from && a.to === b.to && a.fromColumns.join() === b.fromColumns.join() && a.toColumns.join() === b.toColumns.join();

/** The links with those answers, as notes.Apply on the Go side does it for the team's file. */
function answered(relations: Relation[], tried: Tried[]): Relation[] {
  return tried.reduce(
    (links, { guess, right }) =>
      links.flatMap((r) => {
        if (sameLink(r, guess)) return right ? [{ ...r, certainty: "confirmed" as const, evidence: undefined }] : [];
        // A column with a confirmed target needs no other guess.
        return right && isGuess(r) && r.from === guess.from && r.fromColumns.join() === guess.fromColumns.join() ? [] : [r];
      }),
    relations,
  );
}

export const plansWith = ({ schema, stats, changes, plans }: Loaded, tried: Tried[]) =>
  tried.length > 0 ? plansFrom(withLinks(schema, answered(schema.relations, tried)), stats, changes) : plans;

function plansFrom(schema: Schema, stats: Record<string, TableStat>, changes: Change[]): Plans {
  const guesses = schema.relations.filter(isGuess).length;
  const all = plansOf(schema, stats, changes, guesses);
  return guesses > 0 ? { ...all, facts: plansOf(withoutGuesses(schema), stats, changes, guesses) } : all;
}

function plansOf(schema: Schema, stats: Record<string, TableStat>, changes: Change[], guesses: number): Plans {
  return {
    guesses,
    area: index(schema, stats, changes, "area"),
    schema: index(bySchema(schema), stats, changes, "schema"),
    ...(schema.databases ? { databases: index(byDatabase(schema, schema.databases), stats, changes, "database") } : {}),
  };
}

/** Only what a foreign key or the team says. Tables stay in their areas; the drawings are laid out from the links left. */
const withoutGuesses = (s: Schema): Schema => ({ ...withLinks(s, s.relations.filter((r) => !isGuess(r))), factsOnly: true });

/** The same tables with other links, and what to read first counted from those. */
function withLinks(s: Schema, relations: Relation[]): Schema {
  const using = (table: string) => new Set(relations.filter((r) => r.to === table && r.from !== table).map((r) => r.from)).size;
  const startHere = s.startHere
    .map(({ table }) => ({ table, uses: using(table) }))
    .filter((e) => e.uses > 1)
    .sort((a, b) => b.uses - a.uses)
    .map(({ table, uses }) => ({ table, reason: `${uses} tables point to it` }));
  return { ...s, relations, startHere };
}

export const schemaGroup = (name: string) => `schema:${name}`;
export const databaseGroup = (name: string) => `database:${name}`;

/** The tables' IDs, those that most others point to first. */
function byUse(s: Schema, tables: Table[]): string[] {
  const used = new Map([...Map.groupBy(s.relations, (r) => r.to)].map(([id, rs]) => [id, new Set(rs.map((r) => r.from)).size]));
  return tables.map((t) => t.id).sort((a, b) => (used.get(b) ?? 0) - (used.get(a) ?? 0) || a.localeCompare(b));
}

function bySchema(s: Schema): Schema {
  // Two databases can both have a catalogue schema.
  const own = (t: Table) => schemaGroup(t.database === undefined ? t.schema : `${t.database}/${t.schema}`);
  const groups = [...Map.groupBy(s.tables, own)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  return {
    ...s,
    tables: s.tables.map((t) => ({ ...t, area: own(t) })),
    areas: groups.map(([id, tables]) => ({ id, name: tables[0]?.schema ?? "", database: tables[0]?.database, tables: byUse(s, tables) })),
  };
}

function byDatabase(s: Schema, names: string[]): Schema {
  return {
    ...s,
    tables: s.tables.map((t) => ({ ...t, area: databaseGroup(t.database ?? "") })),
    areas: names.map((name) => ({ id: databaseGroup(name), name, tables: byUse(s, s.tables.filter((t) => t.database === name)) })),
  };
}

/** Which of these databases an ID starts with. A name can hold a slash too, so the longest one that fits is meant. */
export const databaseIn = (id: string, names: string[] = []): string | undefined =>
  names.filter((n) => id.startsWith(`${n}/`)).sort((a, b) => b.length - a.length)[0];

/** The part of a map of several that is about one database. All links stay, since a path can lead through the others. */
export function within(plan: Plan, database: string): Plan {
  const mine = (id: string) => databaseIn(id, plan.databases) === database;
  const tables = plan.tables.filter((t) => t.database === database);
  const areas = plan.areas.filter((a) => a.database === database);
  const own = new Set(areas.map((a) => a.id));
  return {
    ...plan,
    database,
    within: database,
    areas,
    areaLinks: new Map([...plan.areaLinks].filter(([a]) => own.has(a)).flatMap(([a, to]) => {
      const near = [...to].filter(([b]) => own.has(b));
      return near.length > 0 ? [[a, new Map(near)] as const] : [];
    })),
    tables,
    schemas: new Set(tables.map((t) => t.schema)).size,
    startHere: plan.startHere.filter((s) => mine(s.table)),
    findings: plan.findings.filter((f) => mine(f.table)),
    changes: plan.changes.map((c) => ({ ...c, edits: c.edits.filter((e) => mine(e.of)) })).filter((c) => c.edits.length > 0),
  };
}

/** Several well filled schemas are how the database's own authors grouped it, so that comes first. */
export function naturalGrouping({ schema }: Groupings): Grouping {
  const filled = schema.areas.filter((a) => a.tables.length >= 3);
  const largest = schema.areas[0]?.tables.length ?? 0;
  return filled.length >= 3 && largest < schema.tables.length * 0.8 ? "schema" : "area";
}

function index(s: Schema, stats: Record<string, TableStat>, changes: Change[], unit: Plan["unit"]): Plan {
  const table = new Map(s.tables.map((t) => [t.id, t]));
  const out = Map.groupBy(s.relations, (r) => r.from);
  const into = Map.groupBy(s.relations, (r) => r.to);
  const pointedBy = new Map(
    [...into].map(([id, rs]) => [id, new Set(rs.map((r) => r.from).filter((f) => f !== id)).size]),
  );
  const readBy = new Map<string, string[]>();
  for (const t of s.tables) for (const id of t.readsFrom ?? []) readBy.set(id, [...(readBy.get(id) ?? []), t.id]);
  const areaLinks = new Map<string, Map<string, number>>();
  const count = (a: string, b: string) => {
    const m = areaLinks.get(a) ?? new Map<string, number>();
    m.set(b, (m.get(b) ?? 0) + 1);
    areaLinks.set(a, m);
  };
  for (const r of s.relations) {
    const a = table.get(r.from)?.area;
    const b = table.get(r.to)?.area;
    if (a && b && a !== b) {
      count(a, b);
      count(b, a);
    }
  }
  // A view that reads another group's table links the two as much as a key does.
  for (const t of s.tables) {
    for (const id of t.readsFrom ?? []) {
      const to = table.get(id)?.area;
      if (to && to !== t.area) {
        count(t.area, to);
        count(to, t.area);
      }
    }
  }
  const home = (id: string) => table.get(id)?.database ?? "";
  const across = Map.groupBy(s.relations.filter((r) => home(r.from) !== home(r.to)), (r) => `${home(r.from)}/${home(r.to)}`);
  const bridges = [...across.values()].flatMap((links) => (links[0] ? [{ from: home(links[0].from), to: home(links[0].to), links }] : []));
  return { ...s, unit, bridges, schemas: new Set(s.tables.map((t) => t.schema)).size, table, out, in: into, readBy, pointedBy, areaLinks, stats, changes, area: new Map(s.areas.map((a) => [a.id, a])) };
}

/** The name people use: the schema is only shown when it is not public. */
export const label = (t: Table) => (t.schema === "public" ? t.name : `${t.schema}.${t.name}`);

/** The database a table is in, when that is not the one being looked at. */
export const outsideOf = (t: Table, plan: Plan): string | undefined => (t.database === plan.within ? undefined : t.database);

/** The name of a table where its group is already clear: inside a schema, the schema goes without saying. */
export const innerLabel = (t: Table, plan: Plan) => (plan.unit === "schema" ? t.name : label(t));

export const isView = (t: Table) => t.kind === "view" || t.kind === "materialized view";

/** "184 tables and 53 views": a view is not a table, and people check that number first. */
export function counted(plan: Plan, ids: string[]): string {
  const views = ids.filter((id) => {
    const t = plan.table.get(id);
    return t && isView(t);
  }).length;
  const tables = ids.length - views;
  return [tables > 0 && plural(tables, "table"), views > 0 && plural(views, "view")].filter(Boolean).join(" and ") || "no tables";
}

/** Columns such as payable_id beside payable_type: the row itself says which table it points to. */
export function pointsAnywhere(t: Table): { id: string; type: string }[] {
  const names = new Set(t.columns.map((c) => c.name));
  return t.columns.flatMap(({ name }) => {
    const type = name.replace(/id$/i, (id) => (id === "Id" ? "Type" : "type"));
    return type !== name && /[_a-z]id$/i.test(name) && names.has(type) ? [{ id: name, type }] : [];
  });
}

const whole = new Intl.NumberFormat("en");
const short = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

/** A date without a time, so it is the same day everywhere. */
export const dayOf = (date: string, month: "long" | "short" = "long") =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month, year: month === "long" ? "numeric" : undefined, timeZone: "UTC" }).format(new Date(date));

export const plural = (n: number, one: string, many = `${one}s`) => `${whole.format(n)} ${n === 1 ? one : many}`;

export function rowCount(stat: TableStat | undefined): string | null {
  if (!stat || stat.rows < 0) return null;
  return stat.rows < 1000 ? plural(stat.rows, "row") : `about ${short.format(stat.rows)} rows`;
}

export function byteSize(bytes: number): string {
  const units = ["bytes", "kB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${short.format(n)} ${units[i]}`;
}

/** The everyday name of a type, for the long ones Postgres spells out. */
export const shortType = (type: string) =>
  type
    .replace(/^public\./, "")
    .replace("character varying", "varchar")
    .replace(/^timestamp(\(\d\))? with time zone/, "timestamptz$1")
    .replace(/^(timestamp|time)(\(\d\))? without time zone/, "$1$2");
