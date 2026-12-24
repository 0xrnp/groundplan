import { ChevronRight, Flag, History, Map as MapIcon, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { areaColor } from "./color";
import { type Area, counted, dayOf, type Grouping, innerLabel, isView, label, type Plan } from "./data";
import { Help } from "./help";
import { Name } from "./name";
import { areaHref, changesHref, lookHref, type Route, tableHref } from "./route";
import { Search } from "./search";

export function Sidebar({ plan, route, area, regroup }: { plan: Plan; route: Route; area?: Area; regroup: (by: Grouping) => void }) {
  return (
    <nav className="sidebar" id="sidebar" aria-label="Tables">
      <a className="home" href="#/" aria-current={route.at === "plan" ? "page" : undefined}>
        <MapIcon aria-hidden="true" />
        <span>{plan.database}</span>
      </a>
      <Search plan={plan} />
      <div className="tree">
        {plan.startHere.length > 0 && (
          <>
            <h2>
              Start here <small>tables using it</small>
            </h2>
            <ol>
              {plan.startHere.slice(0, 5).map(({ table, reason }) => {
                const t = plan.table.get(table);
                return (
                  t && (
                    <li key={table} className={areaColor(plan, t.area)}>
                      <a href={tableHref(table)} title={reason} data-table={table}>
                        <span>{label(t)}</span>
                        <small>{plan.pointedBy.get(table)}</small>
                      </a>
                    </li>
                  )
                );
              })}
            </ol>
          </>
        )}
        {plan.findings.length > 0 && (
          <a className="hue-none hints" href={lookHref} aria-current={route.at === "look" ? "page" : undefined}>
            <Flag aria-hidden="true" />
            <span>Worth a look</span>
            <small>{plan.findings.length}</small>
          </a>
        )}
        {plan.changes[0] && (
          <a className="hue-none hints" href={changesHref} aria-current={route.at === "changes" ? "page" : undefined}>
            <History aria-hidden="true" />
            <span>What changed</span>
            <small>{dayOf(plan.changes[0].date, "short")}</small>
          </a>
        )}
        <h2>
          {plan.schemas > 1 ? (
            <span className="switch" role="group" aria-label="Group tables by">
              {(["area", "schema"] as const).map((by) => (
                <button key={by} type="button" aria-pressed={plan.unit === by} onClick={() => regroup(by)}>
                  {by === "area" ? "Areas" : "Schemas"}
                </button>
              ))}
            </span>
          ) : (
            "Areas"
          )}
          <small>tables</small>
        </h2>
        <ul>
          {plan.areas.map((a) => (
            <Branch key={a.id} area={a} plan={plan} route={route} current={a.id === area?.id} />
          ))}
        </ul>
      </div>
      <div className="foot">
        <Help plan={plan} route={route} />
        <Theme />
      </div>
    </nav>
  );
}

/** How many tables, or how many views when it has nothing else. */
function sizeOf(area: Area, plan: Plan): string {
  const tables = area.tables.filter((id) => {
    const t = plan.table.get(id);
    return t && !isView(t);
  }).length;
  return tables > 0 ? String(tables) : counted(plan, area.tables);
}

function Branch({ area, plan, route, current }: { area: Area; plan: Plan; route: Route; current: boolean }) {
  const [open, setOpen] = useState(current);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) setOpen(true);
  }, [current]);
  const chosen = route.at === "table" ? route.id : route.at === "area" ? route.table : undefined;
  const here = current && open && (chosen ?? true);
  // biome-ignore lint: "here" changes once the row to show exists.
  useEffect(() => {
    if (!current) return;
    const at = row.current?.querySelector('[aria-current="page"]') ?? row.current;
    at?.scrollIntoView({ block: "nearest" });
  }, [current, here]);
  return (
    <li ref={row} className={areaColor(plan, area.id)}>
      <div className="branch">
        <button type="button" aria-expanded={open} aria-label={`Tables in ${area.name}`} onClick={() => setOpen(!open)}>
          <ChevronRight />
        </button>
        <a href={areaHref(area.id)} aria-current={current && !chosen ? "page" : undefined} data-area={area.id}>
          <span>{area.name}</span>
          <small title={counted(plan, area.tables)}>{sizeOf(area, plan)}</small>
        </a>
      </div>
      {open && (
        <ul>
          {area.tables.map((id) => {
            const t = plan.table.get(id);
            return (
              t && (
                <li key={id}>
                  <a href={areaHref(area.id, id)} data-table={id} aria-current={chosen === id ? "page" : undefined}>
                    <span>
                      <Name>{innerLabel(t, plan)}</Name>
                    </span>
                  </a>
                </li>
              )
            );
          })}
        </ul>
      )}
    </li>
  );
}

function Theme() {
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem("groundplan-theme");
      if (saved) return saved === "dark";
    } catch {
      // Storage is blocked; follow the system.
    }
    return matchMedia("(prefers-color-scheme: dark)").matches;
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  const flip = () => {
    setDark(!dark);
    try {
      localStorage.setItem("groundplan-theme", dark ? "light" : "dark");
    } catch {
      // It still changes for this visit.
    }
  };
  return (
    <button type="button" className="icon" aria-label={dark ? "Light mode" : "Dark mode"} title={dark ? "Light mode" : "Dark mode"} onClick={flip}>
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
