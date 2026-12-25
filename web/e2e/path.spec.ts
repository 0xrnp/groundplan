import { expect, test } from "@playwright/test";
import type { Plan, Relation, Table } from "../src/data";
import { telling } from "../src/layout";
import { findPaths, lengthOf, pairings, reachable, toSql } from "../src/path";

/** "a.b_id>b" is a key, "a.b_id~b" a guess. */
function plan(...links: string[]) {
  const relations = links.map((l): Relation => {
    const [, from = "", column = "", mark, to = ""] = /^([^.]+)\.(\w+)([>~])(.+)$/.exec(l) ?? [];
    return { from, fromColumns: [column], to, toColumns: ["id"], certainty: mark === ">" ? "declared" : "possible" };
  });
  const pointedBy = new Map<string, number>();
  for (const to of new Set(relations.map((r) => r.to))) pointedBy.set(to, new Set(relations.filter((r) => r.to === to).map((r) => r.from)).size);
  return { relations, pointedBy, table: new Map<string, Table>() };
}

const tableOf = (id: string, name: string, schema = "public", columns: Table["columns"] = []): Table => ({
  id, schema, name, kind: "table", area: "", primaryKey: [], columns, indexes: [], checks: [], triggers: [],
});
const route = (p: ReturnType<typeof findPaths>[number] | undefined) => p && [p.steps[0]?.from, ...p.steps.map((s) => s.to)].join(" ");

const billing = plan(
  ...["refunds", "payments", "invoices", "customers", "wallets", "plans", "taxes", "users"].map((t) => `${t}.organization_id>organizations`),
  "refunds.payment_id>payments",
  "payments.invoice_id>invoices",
  "invoices.customer_id>customers",
  "wallets.customer_id>customers",
  "payments.customer_id~customers",
  "settings.x_id>options",
);

test("a chain of real links comes before a table that everything belongs to", () => {
  const paths = findPaths("refunds", "customers", billing);
  expect(route(paths[0])).toBe("refunds payments invoices customers");
  expect(paths.map(route)).not.toContain("refunds organizations customers");
  expect(new Set(paths.map(route)).size).toBe(paths.length);
});

test("the way back is the same way", () => {
  expect(route(findPaths("customers", "refunds", billing)[0])).toBe("customers invoices payments refunds");
});

test("tables that only share an owner are joined by it, with a warning", () => {
  const [best] = findPaths("wallets", "invoices", billing);
  expect(route(best)).toBe("wallets customers invoices");
  expect(pairings(best?.steps ?? [])).toEqual([{ left: "wallets", shared: "customers", right: "invoices" }]);
  expect(pairings(findPaths("refunds", "customers", billing)[0]?.steps ?? [])).toEqual([]);
});

test("no chain, no route", () => {
  expect(findPaths("refunds", "options", billing)).toEqual([]);
  expect(findPaths("refunds", "refunds", billing)).toEqual([]);
  expect(reachable("settings", billing)).toEqual(new Set(["options"]));
});

test("of two links to one table the plain one is used, and the other kept", () => {
  const [best] = findPaths("issues", "users", plan("issues.last_edited_by_id>users", "issues.user_id>users"));
  expect(best?.steps[0]?.relation.fromColumns).toEqual(["user_id"]);
  expect(best?.steps[0]?.others.map((r) => r.fromColumns[0])).toEqual(["last_edited_by_id"]);
});

test("a link every row has comes before an optional one", () => {
  const known = plan("refunds.note_id>notes", "notes.customer_id>customers", "refunds.payment_id>payments", "payments.customer_id>customers");
  known.table.set("refunds", tableOf("refunds", "refunds", "public", [{ name: "note_id", type: "uuid", nullable: true }, { name: "payment_id", type: "uuid", nullable: false }]));
  expect(findPaths("refunds", "customers", known).map(route)).toEqual(["refunds payments customers", "refunds notes customers"]);
});

test("a table is never visited twice", () => {
  const ring = plan("a.b_id>b", "b.c_id>c", "c.a_id>a", "c.d_id>d", "b.d_id>d");
  for (const p of findPaths("a", "d", ring)) {
    const seen = [p.steps[0]?.from, ...p.steps.map((s) => s.to)];
    expect(new Set(seen).size).toBe(seen.length);
  }
});

test("links both ways between two tables are one step, and neither is hidden", () => {
  const paths = findPaths("users", "teams", plan("users.default_team_id>teams", "teams.owner_id>users"));
  expect(paths).toHaveLength(1);
  const step = paths[0]?.steps[0];
  expect([step?.relation, ...(step?.others ?? [])].map((r) => `${r?.from}.${r?.fromColumns[0]}`).sort()).toEqual(["teams.owner_id", "users.default_team_id"]);
});

test("a column called id gets no credit for its name", () => {
  const [best] = findPaths("profiles", "users", plan("profiles.id>users", "profiles.user_id>users"));
  expect(best?.steps[0]?.relation.fromColumns).toEqual(["user_id"]);
});

test("the warning looks past steps of one row, and stays away when nothing is counted twice", () => {
  const single = (known: ReturnType<typeof plan>, ...columns: string[]) => {
    for (const r of known.relations) r.oneToOne = columns.includes(`${r.from}.${r.fromColumns[0]}`);
    return known;
  };
  const across = single(plan("orders.customer_id>customers", "profiles.customer_id>customers", "addresses.profile_id>profiles"), "profiles.customer_id");
  expect(pairings(findPaths("orders", "addresses", across)[0]?.steps ?? [])).toEqual([{ left: "orders", shared: "customers", right: "addresses" }]);
  const none = single(plan("profiles.user_id>users", "orders.user_id>users"), "profiles.user_id");
  expect(pairings(findPaths("profiles", "orders", none)[0]?.steps ?? [])).toEqual([]);
});

test("real chains are found behind shortcuts that are left out", () => {
  const known = plan(
    ...["a", "b"].map((t) => `${t}.org_id>orgs`),
    ...["a", "b"].map((t) => `${t}.region_id>regions`),
    ...["a", "b"].map((t) => `${t}.zone_id>zones`),
    "a.x_id>x", "x.b_id>b",
    "a.p_id>p", "p.q_id>q", "q.b_id>b",
  );
  expect(findPaths("a", "b", known).map(route)).toEqual(["a x b", "a p q b"]);
});

test("an alias is never the name of another table on the way", () => {
  const ids = ["public.orders", "public.sales_orders", "sales.orders"];
  const tables = new Map(ids.map((id) => [id, tableOf(id, id.split(".")[1] ?? "", id.split(".")[0])] as const));
  const link = (from: string, to: string): Relation => ({ from, fromColumns: ["x_id"], to, toColumns: ["id"], certainty: "declared" });
  const [path] = findPaths("public.orders", "sales.orders", { relations: [link("public.orders", "public.sales_orders"), link("public.sales_orders", "sales.orders")], pointedBy: new Map(), table: tables });
  expect(toSql(path?.steps ?? [], tables)).toContain("join sales.orders as sales_orders_\n  on sales_orders_.id = sales_orders.x_id");
});

test("SQL quotes what it must, and tells tables of the same name apart", () => {
  const tables = new Map(
    ["public/order", "sales/Line Items", "archive/order"].map((id) => {
      const [schema = "", name = ""] = id.split("/");
      return [id, tableOf(id, name, schema)] as const;
    }),
  );
  const link = (from: string, fromColumns: string[], to: string, toColumns: string[], certainty: Relation["certainty"] = "declared"): Relation => ({ from, fromColumns, to, toColumns, certainty });
  const relations = [link("sales/Line Items", ["order", "region"], "public/order", ["id", "region"]), link("sales/Line Items", ["old_id"], "archive/order", ["id"], "likely")];
  const [path] = findPaths("public/order", "archive/order", { relations, pointedBy: new Map(), table: tables });
  expect(toSql(path?.steps ?? [], tables)).toBe(
    [
      "select *",
      'from "order" as public_order',
      'join sales."Line Items"',
      '  on public_order.id = "Line Items"."order"',
      '  and public_order.region = "Line Items".region',
      'join archive."order" as archive_order',
      '  on archive_order.id = "Line Items".old_id -- a guess: no foreign key says so',
    ].join("\n"),
  );
});

test("a path into another database is one query in each, whichever way it runs", () => {
  const known = plan("lines.invoice_id>invoices", "invoices.order_id~orders", "orders.customer_id>customers");
  for (const [id, database] of [["lines", "billing"], ["invoices", "billing"], ["orders", "shop"], ["customers", "shop"]] as const) known.table.set(id, { ...tableOf(id, id), database });
  const [out] = findPaths("lines", "customers", known);
  expect(toSql(out?.steps ?? [], known.table)).toBe(
    `-- 1. In billing
select distinct invoices.order_id
from lines
join invoices
  on invoices.id = lines.invoice_id;

-- 2. In shop, with the values from 1
-- a guess: no foreign key says that these values match
select *
from orders
join customers
  on customers.id = orders.customer_id
where orders.id in (...);`,
  );
  expect(lengthOf(out?.steps ?? [], known.table)).toBe("3 steps");
  const [back] = findPaths("orders", "invoices", known);
  expect(toSql(back?.steps ?? [], known.table)).toBe(
    `-- 1. In shop
select distinct orders.id
from orders;

-- 2. In billing, with the values from 1
-- a guess: no foreign key says that these values match
select *
from invoices
where invoices.order_id in (...);`,
  );
});

test("a line starts at the column of a key that says what it is about", () => {
  const key = (from: string, to: string, columns: [string, string][]): Relation => ({ from, fromColumns: columns.map((c) => c[0]), to, toColumns: columns.map((c) => c[1]), certainty: "declared" });
  const link = key("tasks", "sites", [["project_id", "project_id"], ["site_id", "id"]]);
  const same = key("tasks", "stages", [["project_id", "project_id"], ["stage", "stage"]]);
  const known = { out: new Map([["tasks", [link, same]]]) } as unknown as Plan;
  expect(telling(link, known)).toBe("site_id");
  expect(telling(same, known)).toBe("stage");
  expect(telling(key("tasks", "users", [["user_id", "id"]]), known)).toBe("user_id");
});
