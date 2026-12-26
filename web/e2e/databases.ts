/** Made-up databases, in the shape of data/schema.json, small enough to read and awkward where it matters. */
import type { Change, Column, Finding, Relation, Table } from "../src/data";

interface Database {
  version: number;
  database: string;
  databases?: string[];
  areas: { id: string; name: string; tables: string[]; database?: string; note?: string }[];
  startHere: { table: string; reason: string }[];
  tables: Table[];
  relations: Relation[];
  enums: { name: string; values: string[] }[];
  findings: Finding[];
}

const full = (name: string) => (name.includes(".") ? name : `public.${name}`);

/**
 * Builds a database from lines such as "orders: customer_id>customers note_id~notes total", grouped
 * by area. ">" is a foreign key, "~" a link groundplan found, "<a,b" the tables a view reads.
 */
function database(name: string, areas: Record<string, string[]>): Database {
  const db: Database = { version: 1, database: name, areas: [], startHere: [], tables: [], relations: [], enums: [], findings: [] };
  for (const [area, lines] of Object.entries(areas)) {
    const id = area.toLowerCase().replaceAll(" ", "-");
    const tables: string[] = [];
    for (const line of lines) {
      const [, head = "", rest = ""] = /^([^:]+):?(.*)$/.exec(line) ?? [];
      const [own = "", reads] = head.trim().split("<");
      const table = full(own.trim());
      const [schema = "", ...parts] = table.split(".");
      const columns: Column[] = reads ? [] : [{ name: "id", type: "uuid", nullable: false }];
      for (const word of rest.trim().split(/\s+/).filter(Boolean)) {
        const [, column = "", mark, to = "", rule] = /^(\w+)(?:([>~])([\w.]+)(?:!(\w+))?)?$/.exec(word) ?? [];
        columns.push({ name: column, type: mark ? "uuid" : "text", nullable: !mark });
        if (!mark) continue;
        const declared = mark === ">";
        db.relations.push({
          from: table,
          fromColumns: [column],
          to: full(to),
          toColumns: ["id"],
          certainty: declared ? "declared" : "likely",
          ...(declared
            ? { name: `fk_${own.trim()}_${column}`, onDelete: rule === "cascade" ? "deletes these rows too" : "is blocked" }
            : { evidence: [`${column} is named after ${to}`] }),
        });
      }
      db.tables.push({
        id: table,
        schema,
        name: parts.join("."),
        kind: reads ? "view" : "table",
        area: id,
        primaryKey: reads ? [] : ["id"],
        columns: reads ? [{ name: "total", type: "bigint", nullable: true }] : columns,
        indexes: [],
        checks: [],
        triggers: [],
        ...(reads ? { readsFrom: reads.split(",").map(full) } : {}),
      });
      tables.push(table);
    }
    db.areas.push({ id, name: area, tables });
  }
  const uses = new Map<string, number>();
  for (const r of db.relations) if (r.from !== r.to) uses.set(r.to, (uses.get(r.to) ?? 0) + 1);
  db.startHere = [...uses]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([table, n]) => ({ table, reason: `${n} tables point to it` }));
  return db;
}

const range = <T = string>(n: number, line: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => line(i + 1));

export const shop = database("shop", {
  Customers: [
    "customers: name email address_id>addresses referrer_id~customers",
    "addresses: street city",
    "customer_notes: customer_id>customers body",
    "customer_tags: customer_id>customers!cascade tag",
    "active_customers<customers,orders",
  ],
  Orders: [
    "orders: customer_id>customers shipping_address_id>addresses coupon_id~coupons status voided_at placed_at shipped_at total currency note channel source locale timezone weight priority",
    "order_items: order_id>orders!cascade product_id>products quantity",
    "refunds: order_id>orders payment_id>payments reason",
    "payments: order_id>orders customer_id~customers payable_id payable_type amount",
    "orders_payments_audit: order_id>orders",
    "coupons: code",
    "order_totals<orders,order_items",
  ],
  Catalog: [
    "products: category_id>categories supplier_id>suppliers sku",
    "categories: parent_id>categories title",
    "suppliers: name",
    "product_photos: product_id>products url",
    "price_changes: product_id>products changed_by~staff",
  ],
  Staff: ["staff: name", "shifts: staff_id>staff", "badges: staff_id>staff"],
  "Other tables": ["schema_migrations: version", "settings: value"],
});

/** The shop, with something of every kind to look at, and row counts to put them in order. */
export const untidy = ((): Database & { rows: Record<string, number> } => {
  const db = structuredClone(shop);
  const index = (table: string, name: string, columns: string, rest = "") => {
    const definition = `CREATE INDEX ${name} ON public.${table} USING btree (${columns})${rest}`;
    db.tables.find((t) => t.name === table)?.indexes.push({ name, columns: columns.split(", "), definition });
  };
  index("orders", "orders_customer", "customer_id");
  index("orders", "orders_customer_placed", "customer_id, placed_at");
  index("refunds", "refunds_open", "order_id", " WHERE (reason IS NULL)");
  db.findings = [
    { kind: "unindexed-foreign-key", table: "public.badges", columns: ["staff_id"], to: "public.staff" },
    { kind: "redundant-index", table: "public.orders", index: "orders_customer", coveredBy: "orders_customer_placed" },
    { kind: "unindexed-foreign-key", table: "public.refunds", columns: ["order_id"], to: "public.orders", index: "refunds_open" },
    { kind: "no-primary-key", table: "public.schema_migrations", index: "one_version", columns: ["version"] },
    { kind: "no-primary-key", table: "public.settings" },
    { kind: "unindexed-foreign-key", table: "public.shifts", columns: ["staff_id"], to: "public.staff" },
    ...["addresses", "categories", "coupons", "customer_notes", "customer_tags", "order_items", "payments", "price_changes", "product_photos", "products", "staff", "suppliers"].map(
      (t): Finding => ({ kind: "redundant-index", table: `public.${t}`, index: `${t}_one`, coveredBy: `${t}_two` }),
    ),
  ];
  return { ...db, rows: { "public.refunds": 2_400_000, "public.shifts": 310, "public.badges": -1 } };
})();

/** Two days of migrations of the shop: something new, gone and different of each sort. */
export const history: Change[] = [
  {
    date: "2026-12-24",
    edits: [
      ...range(14, (i): Change["edits"][number] => ({ of: `public.${["addresses", "badges", "categories", "coupons", "customer_notes", "customer_tags", "order_items", "payments", "price_changes", "product_photos", "products", "shifts", "staff", "suppliers"][i - 1]}`, part: "index", name: `one_${i}`, now: "btree (id)" })),
      { of: "public.legacy_orders", was: "table" },
      { of: "public.mood", part: "value", name: "great", now: "value" },
      { of: "public.order_totals", part: "query", was: "aaaaaaaaaaaa", now: "bbbbbbbbbbbb" },
      { of: "public.orders", part: "column", name: "fax", was: "text" },
      { of: "public.orders", part: "column", name: "status", was: "text", now: "public.order_status not null default 'new'::public.order_status" },
      { of: "public.orders", part: "column", name: "total", was: "numeric default '0'::integer", now: "numeric default '0'::numeric" },
      { of: "public.orders", part: "foreign key", name: "customer_id", now: "points to public.customers (id)" },
      { of: "public.orders", part: "check", name: "sane", now: `CHECK (((status)::text <> ''::text) AND ${"(total > (0)::numeric) AND ".repeat(8)}true)` },
      { of: "public.refunds", now: "table" },
    ],
  },
  { date: "2026-12-01", edits: [{ of: "public.refunds", was: "table" }, { of: "public.staff", was: "table", now: "table" }, { of: "public.order_totals", was: "table", now: "view" }] },
  { date: "2026-11-02", edits: [{ of: "public.orders", part: "column", name: "fax", now: "text" }] },
];

/** One area too large to show at once, and a table that hundreds of others use. */
export const large = database("large", {
  Hub: ["projects: name", ...range(60, (i) => `project_part_${i}: project_id>projects`)],
  Events: ["events: project_id>projects", ...range(110, (i) => `event_kind_${i}: event_id>events project_id>projects`)],
  ...Object.fromEntries(range(40, (i) => `Corner ${i}`).map((name, i) => [name, range(4, (j) => `corner_${i}_${j}: project_id>projects`)])),
});

/** Grouped by its authors into schemas, with links between them. */
export const schemas = database("company", {
  Sales: ["sales.orders: person_id>people.person item_id>stock.item", "sales.lines: order_id>sales.orders item_id>stock.item", "sales.quotas: person_id>people.person"],
  People: ["people.person: name", "people.address: person_id>people.person", "people.phone: person_id>people.person"],
  Stock: ["stock.item: name", "stock.bin: item_id>stock.item", "stock.count: bin_id>stock.bin"],
  Reports: ["reports.by_person<sales.orders,people.person", "reports.by_item<sales.lines,stock.item", "reports.by_bin<stock.bin"],
});

export const awkward = ((): Database => {
  const db = database("awkward", {
    Main: [
      `hub: ${range(12, (i) => `c${i}>parent_${i}`).join(" ")}`,
      ...range(12, (i) => `parent_${i}`),
      "pair: x y",
      "twin: px py both_ways>parent_1",
    ],
  });
  const area = db.areas[0];
  // A key of two columns, one column with two keys, a name that breaks addresses, and no columns at all.
  db.relations.push(
    { from: "public.twin", fromColumns: ["px", "py"], to: "public.pair", toColumns: ["x", "y"], certainty: "declared", name: "fk_pair", onDelete: "is blocked" },
    { from: "public.twin", fromColumns: ["both_ways"], to: "public.parent_2", toColumns: ["id"], certainty: "declared", name: "fk_two", onDelete: "is blocked" },
  );
  const odd = 'we/ird "name" é%';
  for (const [name, columns] of [
    [odd, [{ name: "sp ace", type: "uuid", nullable: true }]],
    ["nothing", []],
  ] as [string, Column[]][]) {
    db.tables.push({ id: `public.${name}`, schema: "public", name, kind: "table", area: "main", primaryKey: [], columns, indexes: [], checks: [], triggers: [] });
    area?.tables.push(`public.${name}`);
  }
  db.relations.push({ from: `public.${odd}`, fromColumns: ["sp ace"], to: "public.hub", toColumns: ["id"], certainty: "declared", name: "fk_odd", onDelete: "is blocked" });
  return db;
})();

export const empty = database("empty", {});

/** Puts databases on one map, as internal/several does. A link reads "billing/invoices.order_id~shop/orders". */
function several(parts: Database[], links: string[]): Database {
  const all: Database = { version: 1, database: parts.map((p) => p.database).join(", "), databases: parts.map((p) => p.database), areas: [], startHere: [], tables: [], relations: [], enums: [], findings: [] };
  for (const p of parts) {
    const at = (id: string) => `${p.database}/${id}`;
    all.areas.push(...p.areas.map((a) => ({ ...a, id: at(a.id), database: p.database, tables: a.tables.map(at) })));
    all.startHere.push(...p.startHere.map((s) => ({ ...s, table: at(s.table) })));
    all.tables.push(...p.tables.map((t) => ({ ...t, id: at(t.id), area: at(t.area), database: p.database, ...(t.readsFrom ? { readsFrom: t.readsFrom.map(at) } : {}) })));
    all.relations.push(...p.relations.map((r) => ({ ...r, from: at(r.from), to: at(r.to) })));
    all.findings.push(...p.findings.map((f) => ({ ...f, table: at(f.table), ...(f.to ? { to: at(f.to) } : {}) })));
  }
  for (const link of links) {
    const [, from = "", table = "", column = "", to = "", target = ""] = /^([^/]+)\/(\w+)\.(\w+)~([^/]+)\/(\w+)$/.exec(link) ?? [];
    all.relations.push({
      from: `${from}/public.${table}`,
      fromColumns: [column],
      to: `${to}/public.${target}`,
      toColumns: ["id"],
      certainty: "likely",
      evidence: [`${column} is named after ${target}`, "both are uuid"],
    });
  }
  return all;
}

const billing = database("billing", {
  Invoices: ["invoices: order_id total", "invoice_lines: invoice_id>invoices amount", "payments: invoice_id>invoices customer_id", "orders: invoice_id>invoices"],
  "Other tables": ["settings: value"],
});
const support = database("support", { "All tables": ["tickets: customer_id invoice_id subject", "replies: ticket_id>tickets body"] });

/** Three services with a database each. Two have an orders table, and all but one a settings table. */
export const server = {
  ...several([untidy, billing, support], [
    "billing/invoices.order_id~shop/orders",
    "billing/payments.customer_id~shop/customers",
    "support/tickets.customer_id~shop/customers",
    "support/tickets.invoice_id~billing/invoices",
  ]),
  rows: { "shop/public.refunds": 2_400_000 },
};

/** A dozen databases: one with more areas than fit in its box, one that nothing links to, and long names. */
export const fleet = ((): Database => {
  const long = "warehouse_and_logistics_reporting_archive";
  const names = ["identity", "orders", "billing", "catalogue", "search", "notifications", "payments", "shipping", "returns", "analytics", long, "alone"];
  return several(
    names.map((name) =>
      database(name, {
        [`${name} main things`]: ["things: name user_id order_id item_id", ...range(6, (i) => `thing_part_${i}: thing_id>things`)],
        ...Object.fromEntries(range(name === "orders" ? 14 : name === "alone" ? 1 : 3, (i) => [`${name} group ${i}`, range(3, (j) => `g${i}_${j}: thing_id>things`)])),
      }),
    ),
    [
      ...names.slice(1, 10).map((n) => `${n}/things.user_id~identity/things`),
      ...["billing", "shipping", "returns", "analytics", long].map((n) => `${n}/things.order_id~orders/things`),
      ...["orders", "search", "shipping"].map((n) => `${n}/things.item_id~catalogue/things`),
      ...range(6, (i) => `analytics/thing_part_${i}.thing_id~billing/thing_part_${i}`),
    ],
  );
})();

/** A shop whose team has confirmed one guess and written a note about an area. */
export const answered: Database = {
  ...database("answered", {
    Customers: ["customers", "addresses: customer_id>customers"],
    Orders: ["orders: customer_id>customers address_id~addresses", "refunds: order_id~orders customer_id~customers"],
  }),
};
answered.areas[1] = { ...(answered.areas[1] as (typeof answered.areas)[number]), note: "Ask the shop team" };
for (const r of answered.relations) if (r.fromColumns[0] === "address_id") Object.assign(r, { certainty: "confirmed", evidence: undefined });
