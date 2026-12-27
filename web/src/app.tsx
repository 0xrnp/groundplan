import { PanelLeft } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Answers } from "./answer";
import { Changed } from "./changed";
import { BetweenPanel } from "./between";
import { areaColor } from "./color";
import { type Area, type Bridge, counted, type Grouping, type Groupings, isGuess, label, type Loaded, load, naturalGrouping, type Plan, type Plans, plansWith, plural, type Table, type Tried, within } from "./data";
import { Databases } from "./databases";
import { Drawer } from "./drawer";
import { Erd } from "./erd";
import { Look } from "./look";
import { loadFonts } from "./measure";
import { Overview } from "./overview";
import { findPaths, lengthOf, type Step } from "./path";
import { askForPath } from "./pathask";
import { PathPanel } from "./pathpanel";
import { areaHref, betweenHref, currentRoute, mapHref, type Route, tableHref, useRoute } from "./route";
import { Sidebar } from "./sidebar";
import { setSpot } from "./spot";

export function App() {
  const [state, setState] = useState<{ loaded?: Loaded; error?: string }>({});
  const [tried, setTried] = useState<Tried[]>([]);
  const plans = useMemo(() => state.loaded && plansWith(state.loaded, tried), [state.loaded, tried]);
  const start = useCallback(() => {
    setState({});
    // Tables are sized to their names, so the fonts have to be there first.
    Promise.all([load(), loadFonts()]).then(
      ([loaded]) => setState({ loaded }),
      (err: unknown) => setState({ error: err instanceof Error ? err.message : String(err) }),
    );
  }, []);
  useEffect(start, [start]);
  // The map stays on screen meanwhile, unlike the first time.
  const reload = useCallback(async () => setState({ loaded: await load() }), []);

  if (state.error) {
    return (
      <main className="message" role="alert">
        <h1>The map could not be loaded</h1>
        <p>
          {location.protocol === "file:"
            ? "A browser cannot load this page's data straight from a folder. Open the folder through a web server, or run groundplan open."
            : `The page is here, but its data is not (${state.error}). Check that groundplan is still running, or that the data folder was published too.`}
        </p>
        <button type="button" onClick={start}>
          Try again
        </button>
      </main>
    );
  }
  if (!plans) {
    return (
      <main className="message late" role="status">
        <p>Reading the map</p>
      </main>
    );
  }
  return (
    <Answers canSave={plans.area.canSave} reload={reload} setTried={setTried}>
      <Site plans={plans} />
    </Answers>
  );
}

const groupingKey = "groundplan-group";

/** How this database was last shown, or else what suits it. */
function firstGrouping(plans: Groupings): Grouping {
  if (plans.area.schemas < 2) return "area"; // Nothing to switch between, whatever another database here had saved.
  try {
    const saved = localStorage.getItem(`${groupingKey} ${plans.area.database}`);
    if (saved === "area" || saved === "schema") return saved;
  } catch {
    // Storage is blocked; use the natural one.
  }
  return naturalGrouping(plans);
}

function useGrouping(plans: Groupings, route: Route): [Grouping, (by: Grouping) => void] {
  const { database } = plans.area;
  const [chosen, setChosen] = useState<Record<string, Grouping>>({});
  const first = useMemo(() => firstGrouping(plans), [plans]);
  const own = chosen[database] ?? first;
  // A link to a schema shows schemas, whatever was chosen before.
  const other = own === "area" ? "schema" : "area";
  const by = route.at === "area" && plans[other].area.has(route.id) ? other : own;
  useEffect(() => setChosen((was) => (was[database] === by ? was : { ...was, [database]: by })), [by, database]); // Following such a link stays with schemas for this visit.
  const choose = (next: Grouping) => {
    setChosen((was) => ({ ...was, [database]: next }));
    try {
      localStorage.setItem(`${groupingKey} ${database}`, next);
    } catch {
      // It still changes for this visit.
    }
    if (route.at === "area") location.hash = mapHref(plans.area.within); // That group is not on the other map.
  };
  return [by, choose];
}

/** One level up: a table's own page, that table picked in its area, the area, its database, the whole map. */
function upFrom(route: Route, plan: Plan): string | undefined {
  if (route.at === "plan") return undefined;
  if (route.at === "database" || route.at === "between") return mapHref();
  if (route.at === "look" || route.at === "changes") return mapHref(route.database);
  if (route.at === "area") return route.table ? areaHref(route.id) : mapHref(plan.within);
  if (route.at === "path") return tableHref(route.id);
  const area = plan.table.get(route.id)?.area;
  return area ? areaHref(area, route.id) : mapHref(plan.within);
}

/** Which database a page is about, on a map of several. */
function databaseOf(route: Route, { area, schema, databases }: Plans): string | undefined {
  if (!databases) return undefined;
  if (route.at === "database") return databases.databases?.includes(route.id) ? route.id : undefined;
  if (route.at === "look" || route.at === "changes") return databases.databases?.find((d) => d === route.database);
  if (route.at === "area") return (area.area.get(route.id) ?? schema.area.get(route.id))?.database;
  if (route.at === "table" || route.at === "path") return area.table.get(route.id)?.database;
  return undefined;
}

const factsKey = "groundplan-facts";

/** Whether guesses are hidden, remembered for each database. */
function useFactsOnly(database: string): [boolean, (only: boolean) => void] {
  const [only, setOnly] = useState(() => {
    try {
      return localStorage.getItem(`${factsKey} ${database}`) === "yes";
    } catch {
      return false; // Storage is blocked; show everything.
    }
  });
  const choose = (next: boolean) => {
    setOnly(next);
    try {
      localStorage.setItem(`${factsKey} ${database}`, next ? "yes" : "no");
    } catch {
      // It still changes for this visit.
    }
  };
  return [only, choose];
}

function Site({ plans: loaded }: { plans: Plans }) {
  const route = useRoute();
  const [factsOnly, setFactsOnly] = useFactsOnly(loaded.area.database);
  const all = (factsOnly && loaded.facts) || loaded;
  const everything = all.databases; // Only on a map of several.
  const database = databaseOf(route, all);
  const only = useMemo(() => {
    const seen = new Map<string, Groupings>();
    return (name: string) => {
      const plans = seen.get(name) ?? { area: within(all.area, name), schema: within(all.schema, name) };
      seen.set(name, plans);
      return plans;
    };
  }, [all]);
  const inner = useCallback((name: string) => only(name)[firstGrouping(only(name))], [only]);
  const plans = database === undefined ? all : only(database);
  const [by, regroup] = useGrouping(plans, route);
  const plan = everything && database === undefined ? everything : plans[by];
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
  const bridge = route.at === "between" ? plan.bridges.find((b) => b.from === route.from && b.to === route.to) : undefined;
  const panelled = open !== undefined || bridge !== undefined;
  const [menu, setMenu] = useState(false); // Only matters on a narrow screen, where the sidebar is a sheet.
  const up = upFrom(route, plan);
  const place = `${route.at} ${route.at === "between" ? `${route.from}/${route.to}` : "id" in route ? route.id : `${database ?? ""} ${by}`} ${picked?.id ?? ""} ${route.at === "path" ? route.to : ""}`;
  const before = useRef({ place, table: table?.id, area: area?.id, database });
  const cameFrom = plan.unit === "database" ? before.current.database : before.current.area;
  // Arriving somewhere starts reading there, instead of back at the top of the sidebar.
  useEffect(() => {
    if (before.current.place !== place) {
      const closed = before.current.table;
      const back = !table && closed ? document.querySelector<HTMLElement>(`.card[data-table="${CSS.escape(closed)}"]`) : null;
      (back ?? document.querySelector<HTMLElement>(panelled ? ".drawer [data-arrive]" : "[data-arrive]"))?.focus({ preventScroll: true });
      setSpot(null); // Safari treats this focus like the keyboard's, which would light the table up again.
    }
    before.current = { place, table: table?.id, area: area?.id, database };
  }, [place, table, area, database, panelled]);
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
  const title = path ? `${label(path.from)} to ${label(path.to)}` : table ? label(table) : route.at === "look" ? "Worth a look" : route.at === "changes" ? "What changed" : bridge ? `${bridge.from} relies on ${bridge.to}` : area?.name;
  useEffect(() => {
    document.title = `${title ? `${title}, ` : ""}${plan.database}`;
  }, [title, plan]);
  // biome-ignore lint: going anywhere closes the menu.
  useEffect(() => setMenu(false), [place]);

  return (
    <div className={`app ${table || path || bridge ? "with-drawer" : ""} ${menu ? "with-menu" : ""}`}>
      <button type="button" className="menu icon" aria-expanded={menu} aria-controls="sidebar" aria-label="Tables" onClick={() => setMenu(!menu)}>
        <PanelLeft />
      </button>
      <Sidebar plan={plan} everything={everything} route={route} area={area} regroup={regroup} guesses={loaded.guesses} factsOnly={factsOnly} setFactsOnly={setFactsOnly} />
      {/* One stage for all tables, so moving from table to table glides instead of starting over. */}
      <main className="stage" key={route.at === "area" ? `area ${route.id}` : plan.unit === "database" && (route.at === "plan" || route.at === "between") ? "databases" : `${route.at === "plan" ? "plan" : route.at} ${everything ? (database ?? "") : ""} ${everything && database === undefined ? "" : by}`}>
        <Stage
          route={route}
          plan={plan}
          area={area}
          table={alone}
          picked={picked}
          path={path}
          cameFrom={cameFrom}
          inner={inner}
          showUsers={() => {
            flushSync(() => setPanel(table?.id)); // The list has to be on screen to scroll to it.
            goToUsers();
          }}
        />
      </main>
      {bridge && <BetweenPanel key={place} bridge={bridge} plan={plan} open={panel === place} setOpen={(open) => setPanel(open ? place : undefined)} />}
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
  inner,
  showUsers,
}: {
  route: Route;
  plan: Plan;
  area?: Area;
  table?: Table; // The page is about this table only.
  picked?: Table; // This table is open beside its area.
  path?: { from: Table; to: Table; steps: Step[] };
  cameFrom?: string;
  inner: (database: string) => Plan; // On a map of several, the plan of one of them.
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
  if (route.at === "look" && route.database === plan.within) return <Look plan={plan} />;
  if (route.at === "changes" && route.database === plan.within) return <Changed plan={plan} />;
  if (plan.unit === "database" && (route.at === "plan" || (route.at === "between" && plan.bridges.some((b) => b.from === route.from && b.to === route.to)))) {
    const links = plan.bridges.reduce((sum, b) => sum + b.links.length, 0);
    return (
      <>
        <header className="title">
          <h1 tabIndex={-1} data-arrive>
            {plural(plan.areas.length, "database")}
          </h1>
          <p>
            {counted(plan, plan.tables.map((t) => t.id))}
            {links > 0 ? `, and ${plural(links, "link")} between databases that no foreign key can declare` : plan.factsOnly ? ". Guessed links are hidden" : ". groundplan found no links between them"}
          </p>
        </header>
        <Databases plan={plan} inner={inner} chosen={route.at === "between" ? route : undefined} cameFrom={cameFrom} />
      </>
    );
  }
  if ((route.at === "plan" || (route.at === "database" && route.id === plan.within)) && plan.unit !== "database") {
    const links = plan.relations.filter((r) => plan.table.get(r.from)?.database === plan.within);
    const declared = links.filter((r) => r.certainty === "declared").length;
    const confirmed = links.filter((r) => r.certainty === "confirmed").length;
    const found = links.length - declared - confirmed;
    return (
      <>
        <header className="title">
          <Trail plan={plan} top>
            <h1 tabIndex={-1} data-arrive>
              {plan.database}
            </h1>
          </Trail>
          <p className="chips">
            {counted(plan, plan.tables.map((t) => t.id))} in {plural(plan.areas.length, plan.unit)}, with {plural(declared, "foreign key")}
            {confirmed > 0 && `, ${plural(confirmed, "link")} your team confirmed`}
            {found > 0 && ` and ${plural(found, "more link")} found by groundplan`}
            <Around plan={plan} />
          </p>
        </header>
        <Overview key={plan.unit} plan={plan} cameFrom={cameFrom} />
      </>
    );
  }
  return (
    <div className="message">
      <h1>{route.at === "between" ? `Nothing links ${route.from} to ${route.to}` : `Nothing here is called ${"id" in route ? route.id : "database" in route ? route.database : ""}`}</h1>
      <p>{plan.factsOnly && route.at === "between" ? `Guessed links are hidden. ${howToSee(plan)}` : route.at === "between" ? "One may have been renamed or dropped, or your team marked the links wrong." : "It may have been renamed or dropped since this link was made."}</p>
      <a href="#/">See the whole map</a>
    </div>
  );
}

const howToSee = (plan: Plan) => (plan.noGuesses ? "They are turned off for this map." : "Untick Facts only to see them.");

const firstLook = 30;
const mostOutside = 20;
const mostAround = 4; // Other databases named in the title.
let showedOutside = false; // Whether the reader last looked at areas with their outside links.

/** Where you are, from the whole database down. */
function Trail({ plan, area, top, children }: { plan: Plan; area?: Area; top?: boolean; children?: ReactNode }) {
  return (
    <nav className="trail" aria-label="Where you are">
      {plan.within !== undefined && <a href={mapHref()}>All databases</a>}
      {!top && <a href={mapHref(plan.within)}>{plan.database}</a>}
      {area && (
        <a className={areaColor(plan, area.id)} href={areaHref(area.id)}>
          {area.name}
        </a>
      )}
      {children}
    </nav>
  );
}

/** On a map of several databases, what this one relies on and what relies on it. */
function Around({ plan }: { plan: Plan }) {
  const to = plan.bridges.filter((b) => b.from === plan.within);
  const from = plan.bridges.filter((b) => b.to === plan.within);
  const chips = (bridges: Bridge[], end: "from" | "to") => (
    <>
      {bridges.slice(0, mostAround).map((b) => (
        <a key={b[end]} className={`chip hue-none ${b.links.some(isGuess) ? "guess" : ""}`} href={betweenHref(b.from, b.to)} title={plural(b.links.length, "link")}>
          {b[end]}
        </a>
      ))}
      {bridges.length > mostAround && <a className="chip hue-none" href={mapHref()}>{bridges.length - mostAround} more</a>}
    </>
  );
  return (
    <>
      {to.length > 0 && <span className="linked">Relies on</span>}
      {chips(to, "to")}
      {from.length > 0 && <span className="linked">Used by</span>}
      {chips(from, "from")}
    </>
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
        {area.note && <p className="note">{area.note}</p>}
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
          {lengthOf(steps, plan.table)}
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
      <p>
        {plan.factsOnly
          ? `Guessed links are hidden, so there may be a path through one. ${howToSee(plan)}`
          : "A path follows foreign keys and the links groundplan found. Tables that only meet in the application's code do not show one."}
      </p>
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
            ? plan.factsOnly
              ? "No foreign key or confirmed link here. Guesses are hidden"
              : "Nothing is linked to this table"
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
