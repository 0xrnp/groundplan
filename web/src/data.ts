/** The shape of data/schema.json and data/stats.json; internal/model/model.go is the source. */
export type Certainty = "declared" | "likely" | "possible";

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
}

interface Schema {
  version: number;
  database: string;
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
  /** What its groups are: areas worked out from the links, or the database's own schemas. */
  unit: Grouping;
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

export type Grouping = "area" | "schema";

const supported = 1;

async function read<T>(file: string): Promise<T> {
  const res = await fetch(`data/${file}`);
  if (!res.ok) throw new Error(`${file} answered ${res.status}`);
  return (await res.json()) as T;
}

/** The same database, grouped both ways. */
export type Plans = Record<Grouping, Plan>;

export async function loadPlans(): Promise<Plans> {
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
  return { area: index(schema, stats.tables, changes, "area"), schema: index(bySchema(schema), stats.tables, changes, "schema") };
}

export const schemaGroup = (name: string) => `schema:${name}`;

function bySchema(s: Schema): Schema {
  const used = new Map([...Map.groupBy(s.relations, (r) => r.to)].map(([id, rs]) => [id, new Set(rs.map((r) => r.from)).size]));
  const groups = [...Map.groupBy(s.tables, (t) => t.schema)].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  return {
    ...s,
    tables: s.tables.map((t) => ({ ...t, area: schemaGroup(t.schema) })),
    areas: groups.map(([name, tables]) => ({
      id: schemaGroup(name),
      name,
      tables: tables.map((t) => t.id).sort((a, b) => (used.get(b) ?? 0) - (used.get(a) ?? 0) || a.localeCompare(b)),
    })),
  };
}

/** Several well filled schemas are how the database's own authors grouped it, so that comes first. */
export function naturalGrouping({ schema }: Plans): Grouping {
  const filled = schema.areas.filter((a) => a.tables.length >= 3);
  const largest = schema.areas[0]?.tables.length ?? 0;
  return filled.length >= 3 && largest < schema.tables.length * 0.8 ? "schema" : "area";
}

function index(s: Schema, stats: Record<string, TableStat>, changes: Change[], unit: Grouping): Plan {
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
  return { ...s, unit, schemas: new Set(s.tables.map((t) => t.schema)).size, table, out, in: into, readBy, pointedBy, areaLinks, stats, changes, area: new Map(s.areas.map((a) => [a.id, a])) };
}

/** The name people use: the schema is only shown when it is not public. */
export const label = (t: Table) => (t.schema === "public" ? t.name : t.id);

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
