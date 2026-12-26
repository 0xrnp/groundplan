import { memo, type MouseEvent, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { textWidth } from "./measure";
import { Canvas, type CanvasHandle } from "./canvas";
import { areaColor } from "./color";
import { type Area, counted, innerLabel, isView, label, type Plan, plural } from "./data";
import { type Placed, placeAreas, tile } from "./layout";
import { areaHref, mapHref, tableHref } from "./route";
import { type Over, Tip, useTip } from "./tip";


const narrow = "(max-width: 700px)";
const fewAreas = 12;

export const useNarrow = () =>
  useSyncExternalStore(
    (changed) => {
      const m = matchMedia(narrow);
      m.addEventListener("change", changed);
      return () => m.removeEventListener("change", changed);
    },
    () => matchMedia(narrow).matches,
  );

export function Overview({ plan, cameFrom }: { plan: Plan; cameFrom?: string }) {
  return useNarrow() ? <AreaList plan={plan} /> : <AreaMap plan={plan} cameFrom={cameFrom} />;
}

const strongest = (plan: Plan, id: string, most: number) =>
  [...(plan.areaLinks.get(id) ?? [])]
    .sort((a, b) => b[1] - a[1])
    .slice(0, most)
    .map(([to]) => to);

/** On a phone a map of many areas is too small to read or tap, so the areas come as a list. */
function AreaList({ plan }: { plan: Plan }) {
  return (
    <ul className="area-list">
      {plan.areas.map((a) => (
        <li key={a.id}>
          <a className={`tile ${areaColor(plan, a.id)}`} href={areaHref(a.id)}>
            <strong>{a.name}</strong>
            <small>{counted(plan, a.tables)}</small>
            {a.note && <span className="note">{a.note}</span>}
            <span>
              {a.tables
                .slice(0, 3)
                .flatMap((id) => plan.table.get(id) ?? [])
                .map((t) => innerLabel(t, plan))
                .join(", ")}
            </span>
            {plan.areaLinks.has(a.id) && <span>Linked to {strongest(plan, a.id, 3).map((id) => plan.area.get(id)?.name).join(", ")}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

function AreaMap({ plan, cameFrom }: { plan: Plan; cameFrom?: string }) {
  const canvas = useRef<CanvasHandle>(null);
  const [hot, setHot] = useState<string | null>(null);
  const tip = useTip();
  const { placed, w, h } = useMemo(() => placeAreas(plan, Math.max(0.6, (innerWidth - 280) / (innerHeight - 170))), [plan]);
  const links = useMemo(() => pickLinks(plan, placed), [plan, placed]);
  const near = hot ? plan.areaLinks.get(hot) : undefined;
  const size = useMemo(() => ({ w, h }), [w, h]);
  const boxOf = useCallback(
    (id: string | undefined) => {
      const p = placed.find((p) => p.area.id === id);
      return p && { x: p.x, y: p.y, w: tile.w, h: tile.h };
    },
    [placed],
  );
  const enter = useCallback(
    async (id: string) => {
      const part = boxOf(id);
      if (part) await canvas.current?.flyInto(part);
      location.hash = areaHref(id);
    },
    [boxOf],
  );
  return (
    <>
    <Canvas size={size} readable={0.3} largest={1.2} closest={1.6} memory={`map ${plan.unit} ${plan.within ?? ""}`} ref={canvas} cameFrom={boxOf(cameFrom)}
      onZoomOut={plan.within === undefined ? undefined : () => (location.hash = mapHref())}
      onPan={() => {
        setHot(null);
        tip.hide();
      }}
      onZoomInto={(under) => {
        const id = under.closest<HTMLElement>("[data-area]")?.dataset.area;
        if (id) enter(id);
      }}
      label={`Map of ${plan.database}`} tools={
      <p className="legend">
        <span><i className="square" /><i className="square strong" /> a table, stronger when more depend on it</span>
        {plan.tables.some(isView) && <span><i className="square hollow" /> a view</span>}
        <span><i className="wide" /> {links.some((l) => !l.main) ? "strongest links, point at a tile for all" : `linked ${plan.unit}s`}</span>
      </p>
    }>
      <svg className="roads" width={w} height={h} aria-hidden="true">
        {links.map((l) => {
          const lit = hot !== null && (l.a === hot || l.b === hot);
          if (!l.main && !lit) return null;
          return (
            <path
              key={`${l.a} ${l.b}`}
              className={`road ${lit ? `lit ${areaColor(plan, hot ?? undefined)}` : hot ? "dim" : ""}`}
              d={l.path}
              strokeWidth={Math.min(9, 1.5 + Math.log2(l.count) * 1.2)}
            />
          );
        })}
      </svg>
      {placed.map((p) => (
        <Tile
          key={p.area.id}
          at={p}
          plan={plan}
          state={!hot || hot === p.area.id ? "" : near?.has(p.area.id) ? "near" : "dim"}
          links={near?.get(p.area.id)}
          setHot={setHot}
          over={tip.over}
          enter={enter}
        />
      ))}
    </Canvas>
    <Tip box={tip.box} />
    </>
  );
}

/**
 * Every link between areas. A small map always shows the main ones. On a big one a line across the map
 * would run behind many tiles, so only those between neighbours show until someone points at an area.
 */
function pickLinks(plan: Plan, placed: Placed[]) {
  const at = new Map(placed.map((p) => [p.area.id, { ...p, x: p.x + tile.w / 2, y: p.y + tile.h / 2 }]));
  const main = new Set<string>();
  const key = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);
  for (const a of plan.areaLinks.keys()) for (const b of strongest(plan, a, 3)) main.add(key(a, b));
  return [...plan.areaLinks].flatMap(([a, to]) =>
    [...to].flatMap(([b, count]) => {
      const p = at.get(a);
      const q = at.get(b);
      if (a > b || !p || !q) return [];
      // Bend across the longer side, so lines leave a tile squarely and pass between the others.
      const wide = Math.abs(p.x - q.x) >= Math.abs(p.y - q.y);
      const bend = wide
        ? `C${(p.x + q.x) / 2} ${p.y} ${(p.x + q.x) / 2} ${q.y}`
        : `C${p.x} ${(p.y + q.y) / 2} ${q.x} ${(p.y + q.y) / 2}`;
      const beside = Math.abs(p.col - q.col) + Math.abs(p.row - q.row) === 1;
      return [{ a, b, count, main: main.has(key(a, b)) && (beside || placed.length <= fewAreas), path: `M${p.x} ${p.y}${bend} ${q.x} ${q.y}` }];
    }),
  );
}

function Tile({
  at: { area, x, y },
  plan,
  state,
  links,
  setHot,
  over,
  enter,
}: {
  at: Placed;
  plan: Plan;
  state: string;
  links: number | undefined;
  setHot: (id: string | null) => void;
  over: Over;
  enter: (id: string) => void;
}) {
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return; // A new tab, as for any link.
    e.preventDefault();
    enter(area.id);
  };
  // As many names as the dots leave room for.
  const dot = dotSize(area);
  const rows = Math.ceil(area.tables.length / Math.floor((tile.w - 34 + dot.gap) / (dot.size + dot.gap)));
  const names = Math.min(3, Math.floor((tile.h - 94 - rows * (dot.size + dot.gap)) / 22));
  const longTitle = textWidth(area.name, 25, 600) > tile.w - 34;
  return (
    <section
      className={`tile ${state} ${weightOf(area, plan)} ${longTitle ? "long" : ""} ${areaColor(plan, area.id)}`}
      style={{ left: x, top: y, width: tile.w, height: tile.h }}
      data-area={area.id}
      onPointerEnter={() => setHot(area.id)}
      onPointerLeave={() => setHot(null)}
    >
      <h2>
        <a href={areaHref(area.id)} draggable={false} onClick={open} onFocus={() => setHot(area.id)} onBlur={() => setHot(null)}>
          {area.name}
        </a>
      </h2>
      <p>{links ? plural(links, "link") : counted(plan, area.tables)}</p>
      <Dots area={area} plan={plan} over={over} />
      <ul>
        {area.tables.slice(0, names).map((id) => {
          const t = plan.table.get(id);
          return (
            t && (
              <li key={id}>
                {/* Tab moves between areas; the sidebar and each area's page reach every table. */}
                <a href={tableHref(id)} data-table={id} tabIndex={-1} draggable={false} title={label(t)}>
                  {innerLabel(t, plan)}
                </a>
              </li>
            )
          );
        })}
      </ul>
    </section>
  );
}

/** The core of the database should stand out from its corners. */
function weightOf(area: Area, plan: Plan): "major" | "minor" | "" {
  const uses = (a: Area) => a.tables.reduce((n, id) => n + (plan.pointedBy.get(id) ?? 0), 0);
  const mine = uses(area);
  const above = plan.areas.filter((a) => uses(a) > mine).length;
  if (above < Math.max(2, plan.areas.length / 5)) return "major";
  return mine < 6 && area.tables.length < 10 ? "minor" : "";
}

function dotSize({ tables }: Area) {
  const size = tables.length > 72 ? 7 : tables.length > 40 ? 9 : 12;
  return { size, gap: size > 9 ? 4 : 3 };
}

/** One dot per table, stronger when more of the database depends on it. */
const Dots = memo(function Dots({ area, plan, over }: { area: Area; plan: Plan; over: Over }) {
  const { size, gap } = dotSize(area);
  return (
    <div className="dots" style={{ gridTemplateColumns: `repeat(auto-fill, ${size}px)`, gap }} aria-hidden="true">
      {area.tables.map((id) => {
        const n = plan.pointedBy.get(id) ?? 0;
        const t = plan.table.get(id);
        return (
          <a
            key={id}
            href={tableHref(id)}
            data-table={id}
            tabIndex={-1}
            draggable={false}
            {...over(t ? label(t) : id, n > 0 ? `${plural(n, "table")} point${n === 1 ? "s" : ""} to it` : undefined)}
            className={t && isView(t) ? "view" : undefined}
            style={{ height: size, opacity: t && isView(t) ? 0.75 : Math.min(1, 0.26 + Math.log2(1 + n) * 0.17) }}
          />
        );
      })}
    </div>
  );
});
