import { PanelLeft } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Changed } from "./changed";
import { areaColor } from "./color";
import { type Area, counted, type Grouping, label, loadPlans, naturalGrouping, type Plan, type Plans, plural, type Table } from "./data";
import { Drawer } from "./drawer";
import { Erd } from "./erd";
import { Look } from "./look";
import { loadFonts } from "./measure";
import { Overview } from "./overview";
import { findPaths, type Step } from "./path";
import { askForPath } from "./pathask";
import { PathPanel } from "./pathpanel";
import { areaHref, currentRoute, type Route, tableHref, useRoute } from "./route";
import { Sidebar } from "./sidebar";
import { setSpot } from "./spot";

export function App() {
  const [state, setState] = useState<{ plans?: Plans; error?: string }>({});
  const load = useCallback(() => {
    setState({});
    // Tables are sized to their names, so the fonts have to be there first.
    Promise.all([loadPlans(), loadFonts()]).then(
      ([plans]) => setState({ plans }),
      (err: unknown) => setState({ error: err instanceof Error ? err.message : String(err) }),
    );
  }, []);
  useEffect(load, [load]);

  if (state.error) {
    return (
      <main className="message" role="alert">
        <h1>The map could not be loaded</h1>
        <p>
          {location.protocol === "file:"
            ? "A browser cannot load this page's data straight from a folder. Open the folder through a web server, or run groundplan open."
            : `The page is here, but its data is not (${state.error}). Check that groundplan is still running, or that the data folder was published too.`}
        </p>
        <button type="button" onClick={load}>
          Try again
        </button>
      </main>
    );
  }
  if (!state.plans) {
    return (
      <main className="message late" role="status">
        <p>Reading the map</p>
      </main>
    );
  }
  return <Site plans={state.plans} />;
}

const groupingKey = "groundplan-group";

function useGrouping(plans: Plans, route: Route): [Grouping, (by: Grouping) => void] {
  const [chosen, setChosen] = useState<Grouping>(() => {
    if (plans.area.schemas < 2) return "area"; // Nothing to switch between, whatever another database here had saved.
    try {
      const saved = localStorage.getItem(`${groupingKey} ${plans.area.database}`);
      if (saved === "area" || saved === "schema") return saved;
    } catch {
      // Storage is blocked; use the natural one.
    }
    return naturalGrouping(plans);
  });
  // A link to a schema shows schemas, whatever was chosen before.
  const by = route.at === "area" && plans[chosen === "area" ? "schema" : "area"].area.has(route.id) ? (chosen === "area" ? "schema" : "area") : chosen;
  useEffect(() => setChosen(by), [by]); // Following such a link stays with schemas for this visit.
  const choose = (next: Grouping) => {
    setChosen(next);
    try {
      localStorage.setItem(`${groupingKey} ${plans.area.database}`, next);
    } catch {
      // It still changes for this visit.
    }
    if (route.at === "area") location.hash = "#/"; // That group is not on the other map.
  };
  return [by, choose];
}

/** One level up: a table's own page, that table picked in its area, the area, the whole map. */
function upFrom(route: Route, plan: Plan): string | undefined {
  if (route.at === "plan") return undefined;
  if (route.at === "look" || route.at === "changes") return "#/";
  if (route.at === "area") return route.table ? areaHref(route.id) : "#/";
  if (route.at === "path") return tableHref(route.id);
  const area = plan.table.get(route.id)?.area;
  return area ? areaHref(area, route.id) : "#/";
}

function Site({ plans }: { plans: Plans }) {
  const route = useRoute();
  const [by, regroup] = useGrouping(plans, route);
  const plan = plans[by];
  const inArea = route.at === "area" ? plan.area.get(route.id) : undefined;
  const picked = route.at === "area" && route.table && inArea?.tables.includes(route.table) ? plan.table.get(route.table) : undefined;
  const alone = route.at === "table" ? plan.table.get(route.id) : undefined;
  const table = alone ?? picked;
  const ends = route.at === "path" ? { from: plan.table.get(route.id), to: plan.table.get(route.to) } : undefined;
  const paths = useMemo(() => (ends?.from && ends.to ? findPaths(ends.from.id, ends.to.id, plan) : []), [ends?.from, ends?.to, plan]);
  const choice = route.at === "path" && paths[route.choice] ? route.choice : 0;
  const path = ends?.from && ends.to && paths[choice] ? { from: ends.from, to: ends.to, steps: paths[choice].steps } : undefined;
  const area = inArea ?? plan.area.get(alone?.area ?? "");
  const open = table ?? path?.from;
  const panelled = open !== undefined;
  const [menu, setMenu] = useState(false); // Only matters on a narrow screen, where the sidebar is a sheet.
  const up = upFrom(route, plan);
  const place = `${route.at} ${"id" in route ? route.id : by} ${picked?.id ?? ""} ${route.at === "path" ? route.to : ""}`;
  const before = useRef({ place, table: table?.id, area: area?.id });
  const cameFrom = before.current.area;
  // Arriving somewhere starts reading there, instead of back at the top of the sidebar.
  useEffect(() => {
    if (before.current.place !== place) {
      const closed = before.current.table;
      const back = !table && closed ? document.querySelector<HTMLElement>(`.card[data-table="${CSS.escape(closed)}"]`) : null;
      (back ?? document.querySelector<HTMLElement>(panelled ? ".drawer [data-arrive]" : "[data-arrive]"))?.focus({ preventScroll: true });
      setSpot(null); // Safari treats this focus like the keyboard's, which would light the table up again.
    }
    before.current = { place, table: table?.id, area: area?.id };
  }, [place, table, area, panelled]);
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.key === "p" && open && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element | null)?.closest?.("input")) {
        e.preventDefault(); // Or the letter lands in the search box it opens.
        askForPath(open, plan);
      }
      if (e.key !== "Escape") return;
      // From the address, not the last drawn page, so pressing it twice quickly goes up twice.
      const to = upFrom(currentRoute(), plan);
      if (to) location.hash = to;
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, [plan, open]);
  // A pinch can outlast the map it began on. Until the next map is drawn nothing on it takes the pinch,
  // and the browser would zoom the whole page instead. Pages of text keep the browser's own zoom.
  useEffect(() => {
    const pinch = (e: WheelEvent) => {
      const stage = (e.target as Element | null)?.closest?.(".stage");
      if ((e.ctrlKey || e.metaKey) && stage && !stage.querySelector(".look, .message, .area-list")) e.preventDefault();
    };
    addEventListener("wheel", pinch, { passive: false });
    return () => removeEventListener("wheel", pinch);
  }, []);
  // On a phone the panel starts as a header; this is the table whose panel is open.
  const column = route.at === "table" ? route.column : undefined;
  const [panel, setPanel] = useState(column && table?.id);
  useEffect(() => {
    if (column) setPanel(table?.id);
  }, [column, table]);
  const title = path ? `${label(path.from)} to ${label(path.to)}` : table ? label(table) : route.at === "look" ? "Worth a look" : route.at === "changes" ? "What changed" : area?.name;
  useEffect(() => {
    document.title = `${title ? `${title}, ` : ""}${plan.database}`;
  }, [title, plan]);
  // biome-ignore lint: going anywhere closes the menu.
  useEffect(() => setMenu(false), [place]);

  return (
    <div className={`app ${table || path ? "with-drawer" : ""} ${menu ? "with-menu" : ""}`}>
      <button type="button" className="menu icon" aria-expanded={menu} aria-controls="sidebar" aria-label="Tables" onClick={() => setMenu(!menu)}>
        <PanelLeft />
      </button>
      <Sidebar plan={plan} route={route} area={area} regroup={regroup} />
      {/* One stage for all tables, so moving from table to table glides instead of starting over. */}
      <main className="stage" key={route.at === "area" ? `area ${route.id}` : `${route.at} ${by}`}>
        <Stage
          route={route}
          plan={plan}
          area={area}
          table={alone}
          picked={picked}
          path={path}
          cameFrom={cameFrom}
          showUsers={() => {
            flushSync(() => setPanel(table?.id)); // The list has to be on screen to scroll to it.
            goToUsers();
          }}
        />
      </main>
      {path && <PathPanel from={path.from} to={path.to} paths={paths} chosen={choice} plan={plan} open={panel === place} setOpen={(open) => setPanel(open ? place : undefined)} />}
      {table && <Drawer key={table.id} table={table} plan={plan} column={column} alone={alone !== undefined} close={up ?? "#/"} open={panel === table.id} setOpen={(open) => setPanel(open ? table.id : undefined)} />}
    </div>
  );
}

function Stage({
  route,
  plan,
  area,
  table,
  picked,
  path,
  cameFrom,
  showUsers,
}: {
  route: Route;
  plan: Plan;
  area?: Area;
  table?: Table; // The page is about this table only.
  picked?: Table; // This table is open beside its area.
  path?: { from: Table; to: Table; steps: Step[] };
  cameFrom?: string;
  showUsers: () => void;
}) {
  if (plan.tables.length === 0) {
    return (
      <div className="message">
        <h1>{plan.database} has no tables yet</h1>
        <p>If you expected some, check that you connected to the right database and that your user may see its schemas.</p>
      </div>
    );
  }
  if (path) return <PathStage {...path} plan={plan} />;
  if (route.at === "path") return <NoPath route={route} plan={plan} />;
  if (table) return <Neighbours table={table} plan={plan} showUsers={showUsers} />;
  if (route.at === "area" && area) return <AreaStage area={area} plan={plan} picked={picked} />;
  if (route.at === "look") return <Look plan={plan} />;
  if (route.at === "changes") return <Changed plan={plan} />;
  if (route.at === "plan") {
    const declared = plan.relations.filter((r) => r.certainty === "declared").length;
    const found = plan.relations.length - declared;
    return (
      <>
        <header className="title">
          <h1 tabIndex={-1} data-arrive>
            {plan.database}
          </h1>
          <p>
            {counted(plan, [...plan.table.keys()])} in {plural(plan.areas.length, plan.unit)}, with {plural(declared, "foreign key")}
            {found > 0 && ` and ${plural(found, "more link")} found by groundplan`}
          </p>
        </header>
        <Overview key={plan.unit} plan={plan} cameFrom={cameFrom} />
      </>
    );
  }
  return (
    <div className="message">
      <h1>Nothing here is called {route.id}</h1>
      <p>It may have been renamed or dropped since this link was made.</p>
      <a href="#/">See the whole map</a>
    </div>
  );
}

const firstLook = 30;
const mostOutside = 20;
let showedOutside = false; // Whether the reader last looked at areas with their outside links.

/** Where you are, from the whole database down. */
function Trail({ plan, area, children }: { plan: Plan; area?: Area; children?: ReactNode }) {
  return (
    <nav className="trail" aria-label="Where you are">
      <a href="#/">{plan.database}</a>
      {area && (
        <a className={areaColor(plan, area.id)} href={areaHref(area.id)}>
          {area.name}
        </a>
      )}
      {children}
    </nav>
  );
}

function AreaStage({ area, plan, picked }: { area: Area; plan: Plan; picked?: Table }) {
  const [all, setAll] = useState(false);
  const [outside, setOutside] = useState(showedOutside);
  const many = area.tables.length > firstLook + 10;
  // A table picked in the sidebar joins the diagram even when it is not one of the most connected.
  const first = area.tables.slice(0, firstLook);
  const extra = picked && !first.includes(picked.id) ? [picked.id] : [];
  const inside = many && !all ? [...first, ...extra] : area.tables;
  const beyond = useMemo(() => outsideOf(inside, area, plan), [inside.join(), area, plan]);
  const ids = outside ? [...inside, ...beyond] : inside;
  const near = [...(plan.areaLinks.get(area.id) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return (
    <>
      <header className={`title ${areaColor(plan, area.id)}`}>
        <Trail plan={plan}>
          <h1 tabIndex={-1} data-arrive>
            {area.name}
          </h1>
        </Trail>
        <p className="chips">
          {many && !all ? `The ${firstLook} most connected of ${counted(plan, area.tables)}` : counted(plan, area.tables)}
          {many && (
            <button type="button" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : "Show all"}
            </button>
          )}
          {beyond.length > 0 && (
            <button
              type="button"
              className="outside"
              aria-pressed={outside}
              onClick={() => {
                showedOutside = !outside;
                setOutside(!outside);
              }}
            >
              {outside ? "Hide other" : `Add ${plural(beyond.length, "linked table")} from other`} {plan.unit}s
            </button>
          )}
          {near.length > 0 && <span className="linked">Linked to</span>}
          {near.map(([id, n]) => (
              <a key={id} className={`chip ${areaColor(plan, id)}`} href={areaHref(id)} title={plural(n, "link")}>
              {plan.area.get(id)?.name}
            </a>
          ))}
        </p>
      </header>
      <Erd ids={ids} plan={plan} area={area.id} picked={picked?.id} name={area.name} />
    </>
  );
}

/** Tables of other groups that these are linked to, the most linked first. */
function outsideOf(ids: string[], area: Area, plan: Plan): string[] {
  const n = new Map<string, number>();
  const add = (id: string) => {
    if (plan.table.get(id)?.area !== area.id) n.set(id, (n.get(id) ?? 0) + 1);
  };
  for (const id of ids) {
    for (const r of plan.out.get(id) ?? []) add(r.to);
    for (const r of plan.in.get(id) ?? []) add(r.from);
    for (const to of plan.table.get(id)?.readsFrom ?? []) add(to);
  }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, mostOutside).map(([id]) => id);
}

/** The chain between two tables, drawn from the first to the last whichever way its keys point. */
function PathStage({ from, to, steps, plan }: { from: Table; to: Table; steps: Step[]; plan: Plan }) {
  const links = useMemo(() => steps.map((s) => s.relation), [steps]);
  const ids = [from.id, ...steps.map((s) => s.to)];
  return (
    <>
      <header className="title">
        <Trail plan={plan} area={plan.area.get(from.area)}>
          <a href={tableHref(from.id)}>{label(from)}</a>
          <strong>to {label(to)}</strong>
        </Trail>
        <p>
          {plural(steps.length, "join")}
          <button type="button" onClick={() => askForPath(from, plan)}>
            Go to another table
          </button>
        </p>
      </header>
      <Erd ids={ids} plan={plan} steps={links} name={`the path from ${label(from)} to ${label(to)}`} />
    </>
  );
}

function NoPath({ route, plan }: { route: Extract<Route, { at: "path" }>; plan: Plan }) {
  const [from, to] = [plan.table.get(route.id), plan.table.get(route.to)];
  if (!from || !to) {
    return (
      <div className="message">
        <h1>Nothing here is called {from ? route.to : route.id}</h1>
        <p>It may have been renamed or dropped since this link was made.</p>
        <a href="#/">See the whole map</a>
      </div>
    );
  }
  return (
    <div className="message">
      <h1>{from === to ? "Choose two different tables" : `Nothing links ${label(from)} to ${label(to)}`}</h1>
      <p>A path follows foreign keys and the links groundplan found. Tables that only meet in the application's code do not show one.</p>
      <button type="button" onClick={() => askForPath(from, plan)}>
        Go to another table
      </button>
    </div>
  );
}

const mostUsers = 8;
const mostParents = 20;

/** Brings up the panel's full list of the tables that point here. */
function goToUsers() {
  const list = document.getElementById("pointed-to-by");
  if (!(list instanceof HTMLDetailsElement)) return;
  list.open = true;
  list.scrollIntoView({ block: "start" });
  list.querySelector("summary")?.focus({ preventScroll: true });
}

function Neighbours({ table, plan, showUsers }: { table: Table; plan: Plan; showUsers: () => void }) {
  const byWeight = (ids: string[]) =>
    [...new Set(ids)]
      .filter((id) => id !== table.id)
      .sort((a, b) => (plan.pointedBy.get(b) ?? 0) - (plan.pointedBy.get(a) ?? 0) || a.localeCompare(b));
  const to = byWeight([...(plan.out.get(table.id) ?? []).map((r) => r.to), ...(table.readsFrom ?? [])]);
  const from = byWeight([...(plan.in.get(table.id) ?? []).map((r) => r.from), ...(plan.readBy.get(table.id) ?? [])]);
  // Everything it points to, since that is what its rows are made of, and the main ones that use it.
  const order = [...new Set([...to, ...from])];
  const shown = [...new Set([...to.slice(0, mostParents), ...from.slice(0, Math.max(mostUsers, 14 - to.length))])];
  const left = order.length - shown.length;
  return (
    <>
      <header className="title">
        <Trail plan={plan} area={plan.area.get(table.area)}>
          <strong>{label(table)}</strong>
        </Trail>
        <p>
          {order.length === 0
            ? "Nothing is linked to this table"
            : left > 0
              ? `Showing ${shown.length} of ${order.length} linked tables`
              : plural(order.length, "linked table")}
          {left > 0 && (
            <button type="button" onClick={showUsers}>
              See all that use it
            </button>
          )}
        </p>
      </header>
      <Erd ids={[table.id, ...shown]} plan={plan} focus={table.id} area={table.area} name={`${label(table)} and its neighbours`} />
    </>
  );
}
