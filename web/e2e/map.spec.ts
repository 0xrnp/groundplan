import { expect, type Locator, type Page, test as base } from "@playwright/test";
import type { Change } from "../src/data";
import { answered, awkward, empty, fleet, history, large, schemas, server, shop, untidy } from "./databases";

/** Opens a page of a database once its first drawing has settled. */
type Open = (db: { database: string; rows?: Record<string, number>; relations?: object[]; canSave?: boolean; noGuesses?: boolean }, hash?: string, changes?: Change[]) => Promise<void>;

const test = base.extend<{ open: Open; expectErrors: boolean }>({
  expectErrors: [false, { option: true }],
  open: async ({ page, expectErrors }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await use(async (db, hash = "", changes = []) => {
      const tables = Object.fromEntries(Object.entries(db.rows ?? {}).map(([id, rows]) => [id, { rows, bytes: 0 }]));
      await page.route("**/data/schema.json", (r) => r.fulfill({ json: db }));
      await page.route("**/data/stats.json", (r) => r.fulfill({ json: { serverVersion: "18", tables } }));
      await page.route("**/data/changes.json", (r) => r.fulfill({ json: changes }));
      await page.goto(`/${hash}`);
      await page.locator(".tile, .database, .card, .area-list li, .look, .message:not(.late)").first().waitFor(); // "Reading the map" is .late.
      await settled(page);
    });
    if (!expectErrors) expect(errors, "errors on the page").toEqual([]);
  },
});

const table = (id: string) => `#/table/${encodeURIComponent(id)}`;
const card = (page: Page, id: string) => page.locator(`.card[data-table="${id.replaceAll('"', '\\"')}"]`);
const tile = (page: Page, id: string) => page.locator(`.tile[data-area="${id}"]`);
const camera = (page: Page) => page.locator(".layer").evaluate((e) => e.style.transform);
const hash = (page: Page) => decodeURIComponent(new URL(page.url()).hash);

/**
 * Waits until the camera and the tables have stopped gliding. It counts frames the browser has drawn,
 * not time: a busy machine can go a while without drawing one, and everything looks still until then.
 */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let last = "";
        let since = 0;
        let frames = 0;
        const look = (now: number) => {
          const at = [...document.querySelectorAll<HTMLElement>(".layer, .card")].map((e) => JSON.stringify(e.getBoundingClientRect())).join();
          if (at !== last) [last, since, frames] = [at, now, 0];
          else if (++frames >= 8 && now - since >= 250) return done();
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error("it is not on screen");
  return b;
}

/** Tables that are not wholly inside the canvas. */
const cutOff = (page: Page) =>
  page.evaluate(() => {
    const c = document.querySelector(".canvas")?.getBoundingClientRect();
    if (!c) return ["no canvas"];
    return [...document.querySelectorAll<HTMLElement>(".card")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top || r.bottom > c.bottom + 1;
      })
      .map((e) => e.dataset.table);
  });

async function zoom(page: Page, at: Locator, by: number, times: number) {
  const b = await box(at);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.keyboard.down("Control");
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(0, by);
    await page.waitForTimeout(20);
  }
  await page.keyboard.up("Control");
}

test.describe("the map", () => {
  test("counts tables and views apart", async ({ page, open }) => {
    await open(shop);
    await expect(page.locator(".title p")).toContainText("20 tables and 2 views in 5 areas");
    await expect(page.locator(".dots a.view")).toHaveCount(2);
  });

  test("shows only the pointed area's links, and lets go when it scrolls away", async ({ page, open }) => {
    await open(shop);
    await tile(page, "orders").hover();
    await expect(tile(page, "staff")).toHaveClass(/dim/);
    await expect(tile(page, "customers")).toHaveClass(/near/);
    await page.mouse.wheel(0, 1500);
    await expect(tile(page, "orders")).not.toBeInViewport({ ratio: 0.9 });
    await expect(page.locator(".road.lit")).toHaveCount(0);
  });

  test("names tables and fits its tiles on a large database", async ({ page, open }) => {
    await open(large);
    await expect(page.locator(".canvas")).toHaveClass(/far/);
    await expect(tile(page, "hub").getByRole("link", { name: "projects", exact: true })).toBeVisible();
    const spilling = await page.locator(".tile").evaluateAll((all) => all.filter((t) => t.scrollHeight > t.clientHeight + 1).length);
    expect(spilling).toBe(0);
  });

  test("comes back to where it was left", async ({ page, open }) => {
    await open(large);
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    await settled(page);
    const was = await camera(page);
    await page.locator('.sidebar a[data-area="events"]').click();
    await card(page, "public.events").waitFor();
    await page.goBack();
    await page.locator(".tile").first().waitFor();
    await expect.poll(() => camera(page)).toBe(was);
  });
});

test.describe("moving between levels", () => {
  test("map, area, a table picked in it, its own page, and back up with Escape", async ({ page, open }) => {
    await open(shop);
    await tile(page, "orders").getByRole("link", { name: "Orders", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
    await card(page, "public.payments").click();
    await expect(page.locator(".drawer h1")).toHaveText("payments");
    await expect(page.locator(".card")).toHaveCount(7);
    await page.getByRole("link", { name: "Show only what it links to" }).click();
    await expect(page).toHaveTitle("payments, shop");
    await expect.poll(() => hash(page)).toBe("#/table/public.payments");
    // Twice quickly goes up twice.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect.poll(() => hash(page)).toBe("#/area/orders");
    await page.keyboard.press("Escape");
    await expect(page.locator(".tile")).toHaveCount(5);
  });

  test("zooming on enters an area, and out leaves it", async ({ page, open }) => {
    await open(shop);
    await zoom(page, tile(page, "orders"), -60, 14);
    await expect.poll(() => hash(page)).toBe("#/area/orders");
    await card(page, "public.orders").waitFor();
    await settled(page);
    await zoom(page, page.locator(".canvas"), 60, 24);
    await expect(page.locator(".tile")).toHaveCount(5);
  });

  test("a pinch that goes on while the next map opens never zooms the page", async ({ page, open }) => {
    await open(shop);
    await page.evaluate(() => {
      addEventListener("wheel", (e) => {
        if (e.ctrlKey && !e.defaultPrevented) document.body.dataset.leaked = "true";
      });
    });
    await zoom(page, tile(page, "orders"), -60, 60);
    await expect.poll(() => hash(page)).toBe("#/area/orders");
    await expect(page.locator("body")).not.toHaveAttribute("data-leaked");
    expect(await page.evaluate(() => innerWidth)).toBe(1440); // Firefox would remember it for the site.
  });

  test("nothing stops the flight into an area", async ({ page, open }) => {
    await open(shop);
    await tile(page, "orders").getByRole("link", { name: "Orders", exact: true }).click();
    await page.keyboard.press("Tab");
    await page.mouse.wheel(0, 100);
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect.poll(() => hash(page)).toBe("#/area/orders");
    await expect(card(page, "public.orders")).toBeVisible();
  });

  test("closing a table lets go of it", async ({ page, open }) => {
    await open(shop, "#/area/orders/public.orders");
    await page.getByRole("link", { name: "Close orders" }).click();
    await expect(page.locator(".drawer")).toHaveCount(0);
    await page.mouse.move(800, 5);
    await expect(page.locator(".card.dim, .card.soft, .link.lit")).toHaveCount(0);
  });

  test("tables glide from one page to the next", async ({ page, open }) => {
    await open(shop, table("public.orders"));
    await card(page, "public.customers").evaluate((e) => e.setAttribute("data-same", "yes"));
    await card(page, "public.customers").click();
    await expect(page.locator(".card.focus")).toHaveAttribute("data-table", "public.customers");
    await expect(card(page, "public.customers")).toHaveAttribute("data-same", "yes");
  });

  test("a link to a dropped table says so", async ({ page, open }) => {
    await open(shop, table("public.gone"));
    await expect(page.getByRole("heading", { name: "Nothing here is called public.gone" })).toBeVisible();
  });
});

test.describe("diagrams", () => {
  test("an area opens whole, at every level of detail, and remembers the level", async ({ page, open }) => {
    await open(shop, "#/area/orders");
    expect(await cutOff(page)).toEqual([]);
    await expect(page.locator(".card .row")).toHaveCount(0);
    await page.getByRole("button", { name: "All columns" }).click();
    const orders = shop.tables.find((t) => t.name === "orders");
    await expect(card(page, "public.orders").locator(".row")).toHaveCount(orders?.columns.length ?? 0);
    await page.getByRole("button", { name: "Keys" }).click();
    await expect(card(page, "public.orders").locator(".row", { hasText: "status" })).toHaveCount(0);
    await page.locator('.sidebar a[data-area="staff"]').click();
    await expect(card(page, "public.shifts").locator(".row").first()).toBeVisible();
  });

  test("linked tables of other areas join on request", async ({ page, open }) => {
    await open(shop, "#/area/orders");
    await page.getByRole("button", { name: /^Add 3 linked tables from other areas/ }).click();
    await expect(card(page, "public.products")).toBeVisible();
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    await card(page, "public.products").click();
    await expect.poll(() => hash(page)).toBe("#/area/catalog/public.products");
  });

  test("a large area starts with its main tables, and one from the sidebar joins them", async ({ page, open }) => {
    await open(large, "#/area/events");
    await expect(page.locator(".card")).toHaveCount(30);
    await page.locator('.sidebar a[data-table="public.event_kind_99"]').click();
    await expect(page.locator(".card")).toHaveCount(31);
    await settled(page);
    await expect(card(page, "public.event_kind_99")).toBeInViewport({ ratio: 0.99 });
    await page.getByRole("button", { name: "Show all" }).click();
    await expect(page.locator(".card")).toHaveCount(111);
    await page.getByRole("button", { name: "Show everything" }).click();
    await settled(page);
    expect(await cutOff(page)).toEqual([]);
  });

  test("a table's page shows every table it points to, and who uses it", async ({ page, open }) => {
    await open(shop, table("public.orders"));
    const main = await box(page.locator(".card.focus"));
    for (const id of ["customers", "addresses", "coupons"]) expect((await box(card(page, `public.${id}`))).x).toBeGreaterThan(main.x);
    for (const id of ["order_items", "refunds", "payments"]) expect((await box(card(page, `public.${id}`))).x).toBeLessThan(main.x);
    // Only lines that touch it, not the ones between its neighbours.
    await expect(page.locator("g.link")).toHaveCount(3 + 4 + 2);
  });

  test("a dragged table takes its lines along, and tidies up", async ({ page, open }) => {
    await open(shop, "#/area/orders");
    const orders = card(page, "public.orders");
    const lines = () => page.locator("g.link > path:first-child").evaluateAll((all) => all.map((p) => p.getAttribute("d")).join());
    const [was, drawn, view] = [await box(orders), await lines(), await camera(page)];
    await page.mouse.move(was.x + 20, was.y + 10);
    await page.mouse.down();
    await page.mouse.move(was.x + 120, was.y + 90, { steps: 8 });
    await page.mouse.up();
    await settled(page);
    const now = await box(orders);
    expect(now.x - was.x).toBeCloseTo(100, -1);
    expect(now.y - was.y).toBeCloseTo(80, -1);
    expect(await lines()).not.toBe(drawn);
    expect(await camera(page)).toBe(view);
    await expect(page.locator(".drawer")).toHaveCount(0);
    await page.getByRole("button", { name: "Tidy up" }).click();
    expect(await lines()).toBe(drawn);
  });

  test("a shaky click is still a click", async ({ page, open }) => {
    await open(shop, "#/area/orders");
    const b = await box(card(page, "public.orders"));
    await page.mouse.move(b.x + 20, b.y + 10);
    await page.mouse.down();
    for (let i = 0; i < 10; i++) await page.mouse.move(b.x + 20 + (i % 2) * 2, b.y + 10 + (i % 3 ? 1 : 0));
    await page.mouse.up();
    await expect(page.locator(".drawer h1")).toHaveText("orders");
  });

  test("names stay whole when zoomed out", async ({ page, open }) => {
    await open(large, "#/area/events");
    // Keys stay in sight down to 40%, and only then give way to names.
    const zoomed = async () => Number.parseInt((await page.locator(".toolbar output").textContent()) ?? "", 10);
    const keys = card(page, "public.event_kind_1").locator(".rows");
    await page.getByRole("button", { name: "Keys" }).click();
    await keys.waitFor();
    await settled(page);
    let least = 100;
    while (await keys.isVisible()) {
      least = await zoomed();
      await page.getByRole("button", { name: "Zoom out" }).click();
      await settled(page);
    }
    expect(least).toBeGreaterThanOrEqual(40);
    expect(least).toBeLessThan(55);
    expect(await zoomed()).toBeLessThanOrEqual(40);
    await expect(page.locator(".canvas")).toHaveClass(/far/);
    const cut = await page.locator(".card strong span").evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    expect(cut).toEqual([]);
  });
});

test.describe("when the layout engine breaks", () => {
  test.use({ expectErrors: true });

  test("a drawing that fails says so and leaves a way on", async ({ page, open }) => {
    await page.route("**/elk-worker*", (r) => r.fulfill({ contentType: "text/javascript", body: "onmessage = () => { throw new Error('broken') }" }));
    await open(shop);
    await page.goto(`/${table("public.orders")}`);
    await expect(page.getByRole("alert")).toContainText("This diagram could not be drawn");
    await expect(page.getByRole("button", { name: "Names" })).toBeVisible();
  });
});

test.describe("pointing at things", () => {
  test("a column lights its own line, from the panel and from the diagram", async ({ page, open }) => {
    await open(shop, table("public.orders"));
    await page.locator(".columns li", { hasText: "customer_id" }).hover();
    await expect(page.locator(".link.one")).toHaveCount(1);
    await expect(page.locator(".card.focus .row.spotted")).toContainText("customer_id");
    await expect(card(page, "public.addresses")).toHaveClass(/dim/);
    await page.locator(".card.focus .row", { hasText: "coupon_id" }).hover();
    await expect(page.locator(".columns .spotted")).toContainText("coupon_id");
  });

  test("a line says what it joins, and why when no key declares it", async ({ page, open }) => {
    await open(shop, table("public.orders"));
    const reach = page.locator(".link.guess .reach").first();
    await reach.dispatchEvent("pointerover", { pointerType: "mouse", bubbles: true });
    await reach.dispatchEvent("pointermove", { pointerType: "mouse", clientX: 500, clientY: 400, bubbles: true });
    await expect(page.locator(".tip")).toContainText("orders.coupon_id points to coupons.id");
    await expect(page.locator(".tip")).toContainText("no foreign key: coupon_id is named after coupons");
    await expect(page.locator(".link.one")).toHaveCount(1);
  });

  test("a table that is not on the diagram changes nothing", async ({ page, open }) => {
    await open(shop, "#/area/customers/public.customers");
    await page.mouse.move(800, 5);
    const faded = await page.locator(".card.soft").count();
    await page.locator("#pointed-to-by li", { hasText: "payments" }).hover(); // It lives in another area.
    await expect(page.locator(".card.soft")).toHaveCount(faded);
    await expect(page.locator(".card.dim")).toHaveCount(0);
    await expect(page.locator(".card.focus")).not.toHaveClass(/dim|soft/);
  });
});

test.describe("the panel", () => {
  test("starts with who uses the table and what deleting a row does", async ({ page, open }) => {
    await open(shop, table("public.customers"));
    const first = page.locator(".drawer details").first();
    await expect(first.locator("h2")).toHaveText("Used by");
    await expect(first.locator(".n")).toHaveText("4 tables and 1 view");
    await expect(first.locator(".rule")).toHaveText("Deleting a customers row is blocked while 2 of these tables point to it. It would also change rows in 1 more.");
    await expect(first.locator("li", { hasText: "customer_tags" })).toContainText("deletes these rows too");
    await expect(first.locator(".chips a")).toHaveAttribute("href", "#/table/public.active_customers");
  });

  test("names each key, and columns that can point anywhere", async ({ page, open }) => {
    await open(shop, table("public.payments"));
    await expect(page.locator(".drawer")).toContainText("fk_payments_order_id");
    await expect(page.locator(".drawer")).toContainText("payable_id points to a different table per row. payable_type says which.");
  });

  test("keeps a table that hundreds use readable", async ({ page, open }) => {
    await open(large, table("public.projects"));
    const users = page.locator("#pointed-to-by");
    await expect(users.locator(".n")).toHaveText("331 tables");
    await expect(users.locator(".relations > li")).toHaveCount(8);
    await users.getByLabel("Filter these tables").fill("event kind 9");
    await expect(users.locator(".relations > li")).toHaveCount(8);
    await users.getByLabel("Filter these tables").fill("event_kind_99");
    await expect(users.locator(".relations > li")).toHaveCount(1);
  });

  test("filters columns and copies the name", async ({ page, open, browserName, context }) => {
    if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(shop, table("public.orders"));
    await page.getByLabel("Filter columns").fill("_at");
    await expect(page.locator(".columns li")).toHaveCount(3);
    await page.getByLabel("Filter columns").fill("zzz");
    await expect(page.getByText("No column has “zzz” in its name or type.")).toBeVisible();
    await page.getByRole("button", { name: "Copy the name orders" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  });
});

test.describe("search and help", () => {
  test("words match in any order, and a column is brought into view", async ({ page, open }) => {
    await open(shop);
    await page.keyboard.press("/");
    await page.keyboard.type("payment order");
    await expect(page.locator("#hits li").first()).toContainText("orders_payments_audit");
    await page.getByRole("combobox").fill("orders voided");
    await page.keyboard.press("Enter");
    await expect(page.locator(".columns .found")).toContainText("voided_at");
    await expect(page.locator(".columns .found")).toBeInViewport();
    await page.keyboard.press("Control+k");
    await page.keyboard.type("zzzz");
    await expect(page.locator("dialog [role=status]")).toHaveText("No table or column matches “zzzz”.");
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  });

  test("? explains the page, or what is under the mouse", async ({ page, open }) => {
    await open(shop);
    await page.mouse.move(800, 5);
    await page.keyboard.press("?");
    await expect(page.locator(".help h2")).toHaveText("The shop database");
    await expect(page.locator(".help h2")).toBeFocused();
    await page.keyboard.press("Escape");
    expect(hash(page)).toBe("");
    await tile(page, "orders").hover();
    await page.keyboard.press("?");
    await expect(page.locator(".help h2")).toHaveText("Orders");
    await page.keyboard.press("?");
    await expect(page.locator(".help[open]")).toHaveCount(0);
    await page.goto(`/${table("public.orders")}`);
    await card(page, "public.customers").hover();
    await page.keyboard.press("?");
    await expect(page.locator(".help .about")).toContainText("4 other tables point to it");
  });
});

test.describe("a path between two tables", () => {
  const path = (from: string, to: string) => `#/path/public.${from}/public.${to}`;

  test("is asked for from a table, and reads from left to right", async ({ page, open }) => {
    await open(shop, table("public.refunds"));
    await page.getByRole("button", { name: "Find the path to another table" }).click();
    await expect(page.locator(".search h2")).toHaveText("Path from refunds to");
    await page.keyboard.type("settings");
    await expect(page.locator("dialog [role=status]")).toHaveText("No chain of links joins settings to refunds.");
    await page.getByRole("combobox").fill("refunds");
    await expect(page.locator("dialog [role=status]")).toHaveText("The path starts there. Choose a different table.");
    await page.getByRole("combobox").fill("customers");
    await page.keyboard.press("Enter");
    await expect.poll(() => hash(page)).toBe("#/path/public.refunds/public.customers");
    await expect(page).toHaveTitle("refunds to customers, shop");
    await settled(page);
    const lefts = await Promise.all(["refunds", "orders", "customers"].map(async (t) => (await box(card(page, `public.${t}`))).x));
    expect(lefts).toEqual(lefts.toSorted((a, b) => a - b));
    await expect(page.locator(".card")).toHaveCount(3);
    await expect(page.locator("g.link")).toHaveCount(2);
    expect(await cutOff(page)).toEqual([]);
  });

  test("runs left to right against the keys too, and says what each step means", async ({ page, open }) => {
    await open(shop, path("customers", "refunds"));
    const lefts = await Promise.all(["customers", "orders", "refunds"].map(async (t) => (await box(card(page, `public.${t}`))).x));
    expect(lefts).toEqual(lefts.toSorted((a, b) => a - b));
    await expect(page.locator(".steps li")).toHaveCount(2);
    await expect(page.locator(".steps li").first()).toContainText("One customers row can have many orders rows.");
    await page.locator(".steps li").first().hover();
    await expect(page.locator(".link.one")).toHaveCount(1);
    await page.getByRole("link", { name: "Start from the other end" }).click();
    await expect(page.locator(".steps li").first()).toContainText("Each refunds row points to one orders row.");
  });

  test("gives the SQL, and warns when it pairs rows up", async ({ page, open, browserName, context }) => {
    if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(shop, path("refunds", "customers"));
    const sql = "select *\nfrom refunds\njoin orders\n  on orders.id = refunds.order_id\njoin customers\n  on customers.id = orders.customer_id";
    await expect(page.locator(".sql pre")).toHaveText(sql);
    await expect(page.locator(".caution")).toHaveCount(0);
    await page.getByRole("button", { name: "Copy SQL" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    if (browserName === "chromium") expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sql);
    await page.goto(`/${path("shifts", "badges")}`);
    await expect(page.locator(".caution")).toContainText("every shifts row with every badges row of the same staff row");
  });

  test("offers other routes, and climbs back with Escape", async ({ page, open }) => {
    await open(shop, path("payments", "customers"));
    const routes = page.getByRole("navigation", { name: "Routes" }).getByRole("link");
    expect(await routes.count()).toBeGreaterThan(1);
    await routes.nth(1).click();
    await expect(routes.nth(1)).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".steps")).toContainText(/A guess, no foreign key|orders/);
    await page.keyboard.press("Escape");
    await expect.poll(() => hash(page)).toBe("#/table/public.payments");
    await page.keyboard.press("p");
    await expect(page.locator(".search h2")).toHaveText("Path from payments to");
    await expect(page.getByRole("combobox")).toHaveValue("");
    await page.keyboard.press("Escape");
    await page.keyboard.press("/");
    await expect(page.locator(".search h2")).toHaveCount(0); // The question was taken back.
  });

  test("mentions a more direct link only when there is not one already", async ({ page, open }) => {
    const path = (from: string, to: string) => `#/path/public.${from}/public.${to}`;
    await open(shop, path("payments", "refunds"));
    await expect(page.locator(".steps li")).toHaveCount(1);
    await expect(page.locator(".caution", { hasText: "more direct link" })).toHaveCount(0);
    await page.goto(`/${path("payments", "products")}`);
    await expect(page.locator(".caution", { hasText: "more direct link" })).toContainText("payments.payable_id can point to different tables");
  });

  test("says when there is none", async ({ page, open }) => {
    await open(shop, path("refunds", "settings"));
    await expect(page.getByRole("heading", { name: "Nothing links refunds to settings" })).toBeVisible();
    await page.goto(`/${path("refunds", "refunds")}`);
    await expect(page.getByRole("heading", { name: "Choose two different tables" })).toBeVisible();
    await page.goto(`/${path("refunds", "gone")}`);
    await expect(page.getByRole("heading", { name: "Nothing here is called public.gone" })).toBeVisible();
  });
});

test.describe("worth a look", () => {
  test("lists what stands out, the largest tables first", async ({ page, open }) => {
    await open(untidy);
    await page.getByRole("link", { name: "Worth a look 18" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page).toHaveTitle("Worth a look, shop");
    await expect(page.locator(".look h2")).toHaveText(["Tables without a primary key 2", "Foreign keys without an index 3", "Indexes that another one covers 13"]);
    const [keys, links, indexes] = [0, 1, 2].map((n) => page.locator(".look section").nth(n).locator("li")) as [Locator, Locator, Locator];
    await expect(keys).toContainText(["version is already unique, so it could be the key.", "No unique index is ready to become one."]);
    // Known sizes come first, and an unknown one is not shown as zero.
    await expect(links).toHaveText([
      /^refunds\s*order_id points to orders\s*Only some rows are in refunds_open \(order_id\) WHERE \(reason IS NULL\)\s*about 2.4M rows$/,
      /^shifts\s*staff_id points to staff\s*310 rows$/,
      /^badges\s*staff_id points to staff$/,
    ]);
    await expect(indexes).toHaveCount(10);
    await expect(indexes.first()).toContainText("orders_customer (customer_id)is covered by orders_customer_placed (customer_id, placed_at)");
    await page.getByRole("button", { name: "Show all 13 tables" }).click();
    await expect(indexes).toHaveCount(13);
    await page.keyboard.press("Escape");
    await expect(page.locator(".tile").first()).toBeVisible();
  });

  test("leads to the column, and the table's own panel says it too", async ({ page, open }) => {
    await open(untidy, "#/look");
    await page.locator(".look").getByRole("link", { name: "order_id" }).click();
    await expect.poll(() => hash(page)).toBe("#/table/public.refunds/order_id");
    await expect(page.locator(".columns .found")).toContainText("order_id");
    const section = page.locator(".drawer details", { hasText: "Worth a look" });
    await expect(section.getByRole("listitem")).toBeHidden();
    await section.locator("summary").click();
    await expect(section.getByRole("listitem")).toHaveText("No index finds every row by order_id.Only some rows are in refunds_open (order_id) WHERE (reason IS NULL)");
  });

  test("explains itself, and stays away when there is nothing", async ({ page, open }) => {
    await open(untidy, "#/look");
    await page.keyboard.press("?");
    await expect(page.locator(".help .about")).toContainText("take each one as a question for the team");
    await open(shop);
    await expect(page.getByRole("link", { name: "Worth a look" })).toHaveCount(0);
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.evaluate(() => { location.hash = "#/look"; });
    await expect(page.locator(".title p")).toContainText("Nothing stands out");
  });
});

test.describe("what changed", () => {
  test("tells each day's story, newest first", async ({ page, open }) => {
    await open(shop, "", history);
    await page.getByRole("link", { name: "What changed 24 Dec" }).click();
    await expect(page).toHaveTitle("What changed, shop");
    await expect(page.locator(".look h2")).toHaveText(["24 December 2026 1 new, 1 gone, 17 changed", "1 December 2026 1 gone, 2 changed", "2 November 2026 1 changed"]);
    const rows = page.locator(".look section").first().locator(":scope > ul > li");
    await expect(rows.nth(0)).toHaveText("Newrefunds");
    await expect(rows.nth(1)).toHaveText("Gonelegacy_orders");
    await expect(rows.nth(1).getByRole("link")).toHaveCount(0); // It has no page any more.
    await expect(rows.nth(2)).toHaveText("enum mood+value great ");
    await expect(rows.nth(3)).toHaveText("order_totals~its query ");
    const orders = rows.nth(4).locator(".edits li");
    await expect(orders).toHaveText(["− fax text", "~ status was text, now order_status not null default 'new'", "~ total was numeric default '0'::integer, now numeric default '0'::numeric", "+foreign key customer_id points to customers (id)", /^\+check sane \(\(\(status\) <> ''\) AND .*… more$/]);
    await expect(orders.nth(0).getByRole("img", { name: "gone" })).toBeVisible();
    await expect(orders.nth(0).getByRole("link")).toHaveCount(0);
    await orders.nth(4).getByRole("button", { name: "more" }).click();
    await expect(orders.nth(4)).toContainText("true) less");
    // Tables where only an index changed come last, and not all at once.
    await expect(rows).toHaveCount(14);
    await page.getByRole("button", { name: "Show 5 more tables" }).click();
    await expect(rows).toHaveCount(19);
    await orders.nth(1).getByRole("link", { name: "status" }).click();
    await expect.poll(() => hash(page)).toBe("#/table/public.orders/status");
  });

  test("a table's panel has its own part of it", async ({ page, open }) => {
    await open(shop, table("public.orders"), history);
    const section = page.locator(".drawer details", { has: page.getByRole("heading", { name: "Changes", exact: true }) });
    await expect(section.locator("summary")).toHaveText("Changeslast on 24 December 2026");
    await section.locator("summary").click();
    await expect(section.locator("h3")).toHaveText(["24 December 2026", "2 November 2026"]);
    await expect(section.locator(".edits").last()).toHaveText("+ fax text");
    await page.goto(`/${table("public.refunds")}`);
    await section.locator("summary").click();
    await expect(section.locator(".edits")).toHaveText(["+ added to the database", "− gone from the database"]); // It went, and came back.
    await page.goto(`/${table("public.staff")}`);
    await section.locator("summary").click();
    await expect(section.locator(".edits").last()).toHaveText("~ dropped and made again");
    await page.goto(`/${table("public.customers")}`);
    await expect(page.locator(".drawer h1")).toHaveText("customers");
    await expect(section).toHaveCount(0);
  });

  test("a map without a history says when it starts", async ({ page, open }) => {
    await open(shop, "#/changes");
    await expect(page.locator(".title p")).toContainText("the history starts with the second build");
    await expect(page.getByRole("link", { name: "What changed" })).toHaveCount(0);
    await page.keyboard.press("?");
    await expect(page.locator(".help .about")).toContainText("renamed shows as one that is gone and one that is new");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator(".tile").first()).toBeVisible();
  });
});

test.describe("grouping by schema", () => {
  test("a database organised in schemas opens that way, with the links between them", async ({ page, open }) => {
    await open(schemas);
    await expect(page.locator(".title p")).toContainText("9 tables and 3 views in 4 schemas");
    await expect(page.locator('.sidebar a[data-area="schema:reports"] small')).toHaveText("3 views");
    await page.mouse.move(800, 5);
    expect(await page.locator(".road").count()).toBeGreaterThan(2);
    await tile(page, "schema:sales").getByRole("link", { name: "sales", exact: true }).click();
    await expect(card(page, "sales.orders").locator("strong")).toHaveText("orders");
    await page.getByRole("button", { name: /linked tables from other schemas/ }).click();
    await expect(card(page, "people.person").locator("strong")).toHaveText("people.person");
    await page.getByRole("button", { name: "Areas" }).click();
    await expect(tile(page, "stock")).toBeVisible();
    await page.reload();
    await expect(tile(page, "stock")).toBeVisible();
  });

  test("one schema offers no choice, whatever was saved", async ({ page, open }) => {
    await page.addInitScript(() => localStorage.setItem("groundplan-group shop", "schema"));
    await open(shop);
    await expect(page.locator(".tile")).toHaveCount(5);
    await expect(page.getByRole("button", { name: "Schemas" })).toHaveCount(0);
  });
});

test.describe("several databases", () => {
  const database = (page: Page, name: string) => page.locator(`.database[data-database="${name}"]`);

  test("start as one map, with what each relies on the others for", async ({ page, open }) => {
    await open(server);
    await expect(page).toHaveTitle("shop, billing, support");
    await expect(page.locator(".title")).toContainText("3 databases27 tables and 2 views, and 4 links between databases that no foreign key can declare");
    await expect(database(page, "shop").locator("li")).toHaveCount(5);
    await expect(page.locator(".carries")).toHaveCount(3);
    // What others rely on is below them.
    const [shopBox, billingBox, supportBox] = [await box(database(page, "shop")), await box(database(page, "billing")), await box(database(page, "support"))];
    expect(supportBox.y).toBeLessThan(billingBox.y);
    expect(billingBox.y).toBeLessThan(shopBox.y);
    await database(page, "support").locator("h2").hover();
    await expect(page.locator(".carries.lit")).toHaveCount(2);
    await page.getByRole("link", { name: "billing relies on shop: order_id to orders customer_id to customers" }).click();
    await expect(page).toHaveTitle("billing relies on shop, shop, billing, support");
    const panel = page.locator(".drawer");
    await expect(panel.locator("h1")).toHaveText("billing relies on shop");
    await expect(panel).toContainText("a foreign key never reaches into another database");
    await expect(panel.locator(".target h2")).toHaveText(["orders used by 1 table", "customers used by 1 table"]);
    await expect(panel.locator(".why").first()).toHaveText("Likely: order_id is named after orders; both are uuid.");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  test("go down to a database, an area and a table, and back up with Escape", async ({ page, open }) => {
    await open(server);
    await database(page, "billing").getByRole("link", { name: "billing", exact: true }).click();
    await expect(page.locator(".trail")).toHaveText("All databasesbilling");
    await expect(page.locator(".tile")).toHaveCount(2);
    await expect(page.locator(".title .chips")).toContainText(/Relies on\s*shop\s*Used by\s*support/);
    await expect(page.locator(".sidebar [data-area]")).toHaveCount(2);
    await tile(page, "billing/invoices").getByRole("link", { name: "Invoices", exact: true }).click();
    await card(page, "billing/public.invoices").click();
    await expect(page.locator(".drawer h1")).toHaveText("invoices");
    await page.getByRole("link", { name: "Show only what it links to" }).click();
    await expect.poll(() => hash(page)).toBe("#/table/billing/public.invoices");
    await expect(card(page, "shop/public.orders").locator(".outside-of")).toHaveText("shop");
    await expect(card(page, "billing/public.payments").locator(".outside-of")).toHaveCount(0);
    await expect(page.locator(".drawer")).toContainText("In another database, where Postgres cannot check it");
    await expect(page.locator(".drawer")).toContainText("From other databases, where Postgres cannot check it");
    for (const at of ["#/area/billing/invoices/billing/public.invoices", "#/area/billing/invoices", "#/database/billing", ""]) {
      await page.keyboard.press("Escape");
      await expect.poll(() => hash(page).replace(/^#\/$/, "")).toBe(at);
    }
    await expect(page.locator(".database")).toHaveCount(3);
  });

  test("one pinch goes into a database and no further, and out of it", async ({ page, open }) => {
    await open(server);
    await zoom(page, database(page, "shop"), -60, 30);
    await expect.poll(() => hash(page)).toBe("#/database/shop");
    await tile(page, "shop/orders").waitFor();
    await settled(page);
    await zoom(page, page.locator(".canvas"), 60, 24);
    await expect(page.locator(".database")).toHaveCount(3);
  });

  test("one pinch goes no further on a computer that keeps stalling", async ({ page, open }) => {
    await open(server);
    // From when the next map is there, the page is held up again and again for longer than a pause between two pinches.
    await page.evaluate(() => {
      const hold = () => {
        const until = performance.now() + 600;
        while (performance.now() < until);
      };
      new MutationObserver((_, watch) => {
        if (!document.querySelector(".tile")) return;
        watch.disconnect();
        hold();
        for (const after of [1, 2, 3, 4]) setTimeout(hold, after * 640);
      }).observe(document.body, { childList: true, subtree: true });
    });
    await zoom(page, database(page, "shop"), -60, 30);
    await expect.poll(() => hash(page)).toBe("#/database/shop");
    await settled(page);
    expect(hash(page)).toBe("#/database/shop");
  });

  test("search covers all of them and says where each table is", async ({ page, open }) => {
    await open(server);
    await page.keyboard.press("/");
    await page.getByRole("combobox").or(page.locator("dialog input")).first().fill("settings");
    const found = page.locator(".search li").filter({ hasText: "settings" });
    await expect(found).toHaveCount(2);
    await expect(found.filter({ hasText: "billing" })).toHaveCount(1);
    await found.filter({ hasText: "billing" }).click();
    await expect.poll(() => hash(page)).toBe("#/table/billing/public.settings");
  });

  test("a path between two of them is one query in each", async ({ page, open }) => {
    await open(server, `#/path/${encodeURIComponent("billing/public.invoice_lines")}/${encodeURIComponent("shop/public.customers")}`);
    await expect(page.locator(".drawer .caution").first()).toContainText("Postgres cannot join across them");
    await expect(page.getByRole("region", { name: "SQL" })).toContainText("-- 2. In shop, with the values from 1");
    await expect(page.locator(".title p")).toContainText("3 steps");
    await expect(page.locator(".steps .outside-of")).toHaveText(["shop"]);
  });

  test("what stands out and what changed cover all, or the one that is open", async ({ page, open }) => {
    const days: Change[] = [{ date: "2026-12-24", edits: [{ of: "billing/public.refunds", was: "table" }, { of: "shop/public.orders", part: "column", name: "fax", was: "text" }] }];
    await open(server, "", days);
    await page.getByRole("link", { name: "Worth a look 18" }).click();
    const first = page.locator(".look li").first();
    await expect(first.locator(".outside-of")).toHaveText(["shop"]); // Once a row is enough.
    await page.getByRole("link", { name: "What changed 24 Dec" }).click();
    await expect(page.locator(".look li .thing, .look section > ul > li > .chip")).toHaveText([/^refunds\s*billing$/, /^orders\s*shop$/]);
    await page.goto("/#/database/billing");
    await expect(page.getByRole("link", { name: "Worth a look" })).toHaveCount(0);
    await page.getByRole("link", { name: "What changed 24 Dec" }).click();
    await expect(page.locator(".look")).toContainText("refunds");
    await expect(page.locator(".look")).not.toContainText("fax");
    await expect(page.locator(".look .outside-of")).toHaveCount(0);
  });

  test("the sidebar goes to a database, and straight to a table in it", async ({ page, open }) => {
    await open(server);
    await page.locator(".sidebar").getByRole("button", { name: "Tables in billing" }).click();
    await page.locator('.sidebar .tree a[data-area="database:billing"]').click();
    await expect.poll(() => hash(page)).toBe("#/database/billing");
    await expect(page.locator(".tile")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await page.locator(".sidebar").getByRole("button", { name: "Tables in billing" }).click();
    await page.locator('.sidebar .tree ul ul a[data-table="billing/public.payments"]').click();
    await expect(page.locator(".trail")).toHaveText("All databasesbillingInvoicespayments");
  });

  test("the map stays as it is while the links of a line are read", async ({ page, open }) => {
    await open(server);
    await page.locator(".layer").evaluate((e) => { e.dataset.same = "yes"; });
    await page.locator(".carries").first().click();
    await expect(page.locator(".drawer h1")).toContainText("relies on");
    await expect(page.locator(".layer")).toHaveAttribute("data-same", "yes");
    await page.keyboard.press("Escape");
    await expect(page.locator(".drawer")).toHaveCount(0);
    await expect(page.locator(".layer")).toHaveAttribute("data-same", "yes");
  });

  test("? says who relies on the one under the mouse", async ({ page, open }) => {
    await open(server);
    await database(page, "shop").locator("h2 small").hover();
    await page.keyboard.press("?");
    await expect(page.locator(".help")).toContainText("Rows in billing and support point to its rows");
    for (const inside of [database(page, "billing").locator("li").first(), page.locator('.sidebar .tree a[data-area="database:billing"]')]) {
      await page.keyboard.press("Escape");
      await inside.hover();
      await page.keyboard.press("?");
      await expect(page.locator(".help .about h2")).toHaveText("billing");
    }
  });

  test("a dozen fit, and a long list in the title moves the map down", async ({ page, open }) => {
    await open(fleet);
    await expect(page.locator(".database")).toHaveCount(12);
    const canvas = await box(page.locator(".canvas"));
    for (const b of await page.locator(".database").all()) {
      const at = await box(b);
      expect(at.x).toBeGreaterThanOrEqual(canvas.x);
      expect(at.x + at.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    }
    await page.goto("/#/database/orders");
    await expect(page.locator(".title .chips")).toContainText("1 more");
    await page.locator(".tile").first().waitFor();
    await settled(page);
    const chips = await box(page.locator(".title .chips"));
    for (const t of await page.locator(".tile").all()) expect((await box(t)).y).toBeGreaterThan(chips.y + chips.height);
  });

  test("a link between two that no longer exists says so", async ({ page, open }) => {
    await open(server, "#/between/shop/support");
    await expect(page.getByRole("heading", { name: "Nothing links shop to support" })).toBeVisible();
    for (const at of ["#/database/nope", "#/look/nope", "#/changes/nope"]) {
      await page.goto(`/${at}`);
      await expect(page.getByRole("heading", { name: "Nothing here is called nope" })).toBeVisible();
    }
    await open(shop, "#/database/nope");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Nothing here is called nope" })).toBeVisible();
  });
});

test.describe("awkward databases", () => {
  for (const [id, lines] of [
    ["public.hub", 13],
    ["public.twin", 3],
    ['public.we/ird "name" é%', 1],
    ["public.nothing", 0],
  ] as const) {
    test(`draws every line of ${id}`, async ({ page, open }) => {
      await open(awkward, table(id));
      await expect(page.locator(".drawer h1")).toHaveText(id.replace("public.", ""));
      await expect(page.locator("g.link")).toHaveCount(lines);
      await expect(page.locator(".apart")).toHaveCount(0);
    });
  }

  test("an empty database, and one whose data is missing at first", async ({ page, open }) => {
    await open(empty);
    await expect(page.getByRole("heading", { name: "empty has no tables yet" })).toBeVisible();
    await page.unroute("**/data/schema.json");
    await page.route("**/data/schema.json", (r) => r.fulfill({ status: 500 }), { times: 1 });
    await page.reload();
    await expect(page.getByRole("alert")).toContainText("could not be loaded");
    await page.route("**/data/schema.json", (r) => r.fulfill({ json: shop }));
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".tile")).toHaveCount(5);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  /** Everything in a list item is inside it, however long the list is. */
  const whole = (page: Page) => page.locator(".area-list li").evaluateAll((all) => all.every((e) => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1));

  test("a long title moves what is below it down", async ({ page, open }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    for (const [at, below] of [["", ".area-list .tile"], ["#/look", ".look section"]] as const) {
      await open(untidy, at);
      await page.reload();
      const first = await box(page.locator(below).first());
      const text = await box(page.locator(".title p"));
      expect(text.height).toBeGreaterThan(50); // Three lines or more.
      expect(first.y).toBeGreaterThanOrEqual(text.y + text.height);
    }
  });

  test("a long list is not squeezed", async ({ page, open }) => {
    await open(large);
    await expect(page.locator(".area-list li")).toHaveCount(42);
    expect(await whole(page)).toBe(true);
  });

  test("databases are a list, with what each relies on", async ({ page, open }) => {
    await open(fleet);
    await expect(page.locator(".area-list li")).toHaveCount(12);
    expect(await whole(page)).toBe(true);
    await page.getByRole("link", { name: "Relies on orders through order_id" }).first().click();
    await expect(page.locator(".drawer h1")).toHaveText("billing relies on orders");
  });

  test("a database's areas are only linked to its own", async ({ page, open }) => {
    await open(server, "#/database/shop");
    await expect(page.locator(".area-list li").first()).toContainText("Linked to Orders");
    await expect(page.locator(".area-list")).not.toContainText("Invoices");
  });

  test("areas are a list, the panel folds, and help opens over the page", async ({ page, open }) => {
    await open(shop);
    await expect(page.locator(".area-list li")).toHaveCount(5);
    await page.keyboard.press("?");
    await expect(page.locator(".help h2")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Tables", exact: true }).click();
    await page.locator('.sidebar a[data-area="orders"]').click();
    await expect(page.locator(".sidebar")).toBeHidden();
    await page.goto(`/${table("public.orders")}`);
    await expect(page.locator(".drawer .body")).toBeHidden();
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.locator(".drawer .body")).toBeVisible();
  });
});

test.describe("what the team has said", () => {
  const addresses = "#/table/public.addresses";

  test("a confirmed link is not shown as a guess, and an area carries its note", async ({ page, open }) => {
    await open(answered, addresses);
    await expect(page.locator(".drawer")).toContainText("No foreign key; your team confirmed it.");
    await expect(page.locator(".drawer .chip.guess")).toHaveCount(0);
    await open(answered, "#/area/orders");
    await page.reload();
    await expect(page.locator(".title .note")).toHaveText("Ask the shop team");
  });

  test("on a hosted page an answer is only tried, and its line can be copied", async ({ page, open }) => {
    let sent = 0;
    await page.route("**/answer", (r) => {
      sent++;
      return r.fulfill({ status: 404 });
    });
    await page.addInitScript(() => {
      navigator.clipboard.writeText = async (text) => void Object.assign(window, { copied: text });
    });
    await open(answered, "#/table/public.refunds");
    const row = page.locator(".drawer .answer");
    const before = await row.count();
    await row.first().getByRole("button", { name: "Wrong" }).click();
    await expect(page.locator(".notice")).toContainText("Not saved, this is a hosted copy");
    await expect(row).toHaveCount(before - 1);
    await page.getByRole("button", { name: "Copy line" }).click();
    const line = await page.evaluate(() => (window as unknown as { copied?: string }).copied ?? "");
    expect(JSON.parse(line)).toMatchObject({ from: "public.refunds", toColumn: "id", right: false });
    const start = page.locator('.tree ol a[data-table="public.customers"]');
    await expect(start).toHaveAttribute("title", `${await start.locator("small").innerText()} tables point to it`);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row).toHaveCount(before);
    await row.first().getByRole("button", { name: "Right" }).click();
    await expect(page.locator(".drawer")).toContainText("your team confirmed it");
    await page.reload();
    await expect(row).toHaveCount(before);
    expect(sent).toBe(0);
  });

  test("a guess is answered with one click, and that can be undone", async ({ page, open }) => {
    const sent: { column: string; right?: boolean }[] = [];
    let db = { ...answered, canSave: true };
    await page.route("**/answer", (r) => {
      const answer = r.request().postDataJSON();
      sent.push(answer);
      const gone = answer.right === false;
      db = { ...answered, canSave: true, relations: answered.relations.filter((l) => !(gone && l.from === answer.from && l.fromColumns[0] === answer.column)) };
      return r.fulfill({ status: 204 });
    });
    await open(db, "#/table/public.refunds");
    await page.route("**/data/schema.json", (r) => r.fulfill({ json: db }));
    const row = page.locator(".drawer .answer");
    const before = await row.count();
    await row.first().getByRole("button", { name: "Wrong" }).click();
    await expect(page.getByRole("status").filter({ hasText: "marked wrong" })).toBeVisible();
    await expect(row).toHaveCount(before - 1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row).toHaveCount(before);
    await expect(page.locator(".notice")).toBeHidden();
    expect(sent.map((s) => s.right)).toEqual([false, undefined]);
    expect(sent[1]?.column).toBe(sent[0]?.column);
  });

  test("a file with something missing is an error with a way to try again", async ({ page }) => {
    await page.route("**/data/schema.json", (r) => r.fulfill({ json: {} }));
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("an answer that could not be saved says why", async ({ page, open }) => {
    await page.route("**/answer", (r) => r.fulfill({ status: 409, body: "mend groundplan.json: it is broken" }));
    await open({ ...answered, canSave: true }, "#/table/public.refunds");
    await page.locator(".drawer .answer").first().getByRole("button", { name: "Right" }).click();
    await expect(page.locator(".notice")).toContainText("Not saved: mend groundplan.json");
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  });

  test("a map made without guesses says so, and has no switch", async ({ page, open }) => {
    const relations = answered.relations.filter((r) => r.certainty === "declared" || r.certainty === "confirmed");
    await open({ ...answered, relations, noGuesses: true }, "#/path/public.refunds/public.customers");
    await expect(page.locator(".message")).toContainText("turned off for this map");
    await expect(page.locator(".facts-only")).toHaveCount(0);
  });

  test("facts only hides the guesses and is remembered", async ({ page, open }) => {
    await open(answered);
    await expect(page.locator(".title p")).toContainText("more link");
    await page.getByRole("checkbox", { name: /Facts only/ }).check();
    await expect(page.locator(".title p")).not.toContainText("more link");
    await expect(page.locator(".title p")).toContainText("your team confirmed");
    await page.reload();
    await expect(page.getByRole("checkbox", { name: /Facts only/ })).toBeChecked();
    await expect(page.locator(".facts-only small")).toContainText("hidden");
  });

  test("facts only never says that nothing depends on a table", async ({ page, open }) => {
    await open(answered, "#/table/public.refunds");
    await page.getByRole("checkbox", { name: /Facts only/ }).check();
    await expect(page.locator(".title p")).toContainText("Guesses are hidden");
  });

  test("there is no switch without guesses", async ({ page, open }) => {
    await open(schemas);
    await expect(page.locator(".facts-only")).toHaveCount(0);
  });
});
