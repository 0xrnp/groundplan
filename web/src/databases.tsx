import type { ElkNode } from "elkjs/lib/elk-api";
import { Database } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, type CanvasHandle } from "./canvas";
import { areaColor } from "./color";
import { type Area, type Bridge, counted, databaseGroup, type Plan, plural, isGuess } from "./data";
import { layOut, type Point, softPath, way } from "./layout";
import { textWidth } from "./measure";
import { useNarrow } from "./overview";
import { areaHref, betweenHref, mapHref } from "./route";

const most = 12; // Groups named in a box,
const mostNames = 4; // and links named on a line.
const row = 36;
const shapes = { DOWN: { w: 620, cols: 3 }, RIGHT: { w: 404, cols: 2 } };
type Direction = keyof typeof shapes;

/** As many columns as leave room for the longest name. */
function columnsFor(areas: Area[], direction: Direction): number {
  const { w, cols } = shapes[direction];
  const longest = Math.max(0, ...areas.slice(0, most).map((a) => textWidth(a.name, 14, 500)));
  for (let n = Math.min(cols, Math.max(1, areas.length)); n > 1; n--) if (longest <= (w - 38 - (n - 1) * 6) / n - 70) return n;
  return 1;
}

/** What a line stands for: each column once, with the table it leads to. */
function carried({ links }: Bridge, plan: Plan) {
  const pairs = links.map((r) => ({ column: r.fromColumns.join(" + "), to: plan.table.get(r.to)?.name ?? r.to }));
  return [...new Map(pairs.map((p) => [`${p.column} ${p.to}`, p])).values()];
}

interface Laid {
  boxes: Map<string, { x: number; y: number; w: number; h: number; cols: number }>;
  lines: { bridge: Bridge; path: string; end: Point; toward: Point; tag: { x: number; y: number; w: number; h: number } }[];
  w: number;
  h: number;
  direction: Direction;
}

/**
 * What a database relies on is drawn below it, so what they all share ends up at the bottom, like a
 * foundation. Many databases can fit better from left to right; the one that shows larger is used.
 */
async function place(plan: Plan, groups: Map<string, Area[]>, bridges: Bridge[], room: { w: number; h: number }): Promise<Laid> {
  const scale = (l: Laid) => Math.min(room.w / l.w, room.h / l.h);
  const down = await arrange(plan, groups, bridges, "DOWN");
  if (scale(down) >= 0.8) return down;
  const right = await arrange(plan, groups, bridges, "RIGHT");
  return scale(right) > scale(down) ? right : down;
}

async function arrange(plan: Plan, groups: Map<string, Area[]>, bridges: Bridge[], direction: Direction): Promise<Laid> {
  const { w } = shapes[direction];
  const boxes = [...groups].map(([id, areas]) => {
    const cols = columnsFor(areas, direction);
    const rows = Math.ceil(Math.min(areas.length, most) / cols);
    return { id, cols, h: 76 + rows * row + (areas.length > most ? 24 : 0) };
  });
  const tag = (b: Bridge) => {
    const all = carried(b, plan);
    const named = all.slice(0, mostNames);
    return {
      width: Math.ceil(Math.max(...named.map((r) => textWidth(r.column, 14, 600) + textWidth(` to ${r.to}`, 14) + 30))),
      height: (named.length + (all.length > mostNames ? 1 : 0)) * 23 + 14,
    };
  };
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "56",
      "elk.spacing.edgeNode": "36",
      "elk.layered.spacing.nodeNodeBetweenLayers": direction === "DOWN" ? "38" : "56",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.aspectRatio": "1.6",
      "elk.padding": "[top=20,left=20,bottom=20,right=20]",
    },
    children: boxes.map((b) => ({ id: b.id, width: w, height: b.h })),
    edges: bridges.map((b, i) => ({
      id: String(i),
      sources: [b.from],
      targets: [b.to],
      labels: [{ id: `tag ${i}`, text: "x", ...tag(b), layoutOptions: { "elk.edgeLabels.inline": "true", "elk.edgeLabels.placement": "CENTER" } }],
    })),
  };
  const laid = await layOut(graph);
  const at = new Map(laid.children?.map((c) => [c.id, c]));
  return {
    w: laid.width ?? 0,
    h: laid.height ?? 0,
    direction,
    boxes: new Map(boxes.map((b) => [b.id, { x: at.get(b.id)?.x ?? 0, y: at.get(b.id)?.y ?? 0, w, h: b.h, cols: b.cols }])),
    lines: (laid.edges ?? []).flatMap((e) => {
      const bridge = bridges[Number(e.id)];
      const s = e.sections?.[0];
      const t = e.labels?.[0];
      if (!bridge || !s || !t) return [];
      const points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      return [
        {
          bridge,
          path: softPath(points),
          end: s.endPoint,
          toward: way(points.at(-2) ?? s.startPoint, s.endPoint),
          tag: { x: t.x ?? 0, y: t.y ?? 0, w: t.width ?? 0, h: t.height ?? 0 },
        },
      ];
    }),
  };
}

const arrow = ({ x, y }: Point, d: Point) => {
  const [bx, by] = [x - d.x * 11, y - d.y * 11];
  return `M${bx - d.y * 6} ${by - d.x * 6}L${x - d.x} ${y - d.y}L${bx + d.y * 6} ${by + d.x * 6}`;
};

interface Props {
  plan: Plan;
  /** One database's own plan, grouped the way it is first shown. */
  inner: (database: string) => Plan;
  chosen?: { from: string; to: string }; // The two whose links are open in the panel.
  cameFrom?: string; // The database the reader is coming out of.
}

/** Every database, what is in it, and what each relies on the others for. */
export function Databases(props: Props) {
  return useNarrow() ? <DatabaseList {...props} /> : <DatabaseMap {...props} />;
}

/** On a phone the boxes would be too small to read or tap. */
function DatabaseList({ plan, inner }: Props) {
  return (
    <ul className="area-list">
      {(plan.databases ?? []).map((name) => {
        const p = inner(name);
        return (
          <li key={name} className="tile hue-none">
            <a href={mapHref(name)}>
              <strong>{name}</strong>
            </a>
            <small>{counted(p, p.tables.map((t) => t.id))}</small>
            <span>
              {p.areas
                .slice(0, 4)
                .map((a) => a.name)
                .join(", ")}
            </span>
            {plan.bridges
              .filter((b) => b.from === name)
              .map((b) => (
                <a key={b.to} className="relies" href={betweenHref(b.from, b.to)}>
                  Relies on {b.to} through {carried(b, plan).map((c) => c.column).join(", ")}
                </a>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

function DatabaseMap({ plan, inner, chosen, cameFrom }: Props) {
  const canvas = useRef<CanvasHandle>(null);
  const [laid, setLaid] = useState<Laid | "failed">();
  const [hot, setHot] = useState<string | null>(null);
  const plans = useMemo(() => new Map((plan.databases ?? []).map((n) => [n, inner(n)])), [plan, inner]);
  useEffect(() => {
    let stale = false;
    const room = { w: Math.max(320, innerWidth - 320), h: Math.max(240, innerHeight - 176) };
    place(plan, new Map([...plans].map(([n, p]) => [n, p.areas])), plan.bridges, room).then(
      (l) => !stale && setLaid(l),
      (err: unknown) => {
        console.error("groundplan: could not lay out the databases", err);
        if (!stale) setLaid("failed");
      },
    );
    return () => {
      stale = true;
    };
  }, [plan, plans]);
  const size = useMemo(() => (laid && laid !== "failed" ? { w: laid.w, h: laid.h } : { w: 1, h: 1 }), [laid]);
  const boxOf = useCallback((name: string | undefined) => (name !== undefined && laid && laid !== "failed" ? laid.boxes.get(name) : undefined), [laid]);
  // The two whose links are open, when the whole map does not fit.
  const [from, to] = [boxOf(chosen?.from), boxOf(chosen?.to)];
  const home = useMemo(() => {
    if (!from || !to) return undefined;
    const [x, y] = [Math.min(from.x, to.x), Math.min(from.y, to.y)];
    return { x, y, w: Math.max(from.x + from.w, to.x + to.w) - x, h: Math.max(from.y + from.h, to.y + to.h) - y };
  }, [from, to]);
  const enter = async (name: string) => {
    const part = boxOf(name);
    if (part) await canvas.current?.flyInto(part);
    location.hash = mapHref(name);
  };
  if (laid === "failed") {
    return (
      <p className="wait" role="alert">
        This map could not be drawn. The sidebar still lists every database.
      </p>
    );
  }
  if (!laid) {
    return (
      <p className="wait late" role="status">
        Drawing {plural(plans.size, "database")}
      </p>
    );
  }
  const keyOf = (b: Bridge) => `${b.from}\n${b.to}`;
  const lit = (b: Bridge) => (hot !== null ? b.from === hot || b.to === hot || keyOf(b) === hot : chosen !== undefined && b.from === chosen.from && b.to === chosen.to);
  const some = chosen !== undefined || hot !== null;
  const near = (name: string) => !some || name === hot || plan.bridges.some((b) => lit(b) && (b.from === name || b.to === name));
  const state = (on: boolean) => (on ? "lit" : some ? "dim" : "");
  return (
    <Canvas
      ref={canvas}
      size={size}
      home={home}
      readable={0.3}
      largest={1.1}
      closest={1.6}
      memory="databases"
      cameFrom={boxOf(cameFrom)}
      label="Map of the databases"
      onPan={() => setHot(null)}
      onZoomInto={(under) => {
        const name = under.closest<HTMLElement>("[data-database]")?.dataset.database;
        if (name) enter(name);
      }}
      tools={
        <p className="legend">
          {plan.bridges.length > 0 && (
            <span>
              {plan.bridges.some((b) => b.links.some(isGuess)) ? (
                <>
                  <i className="guess" /> found by groundplan.
                </>
              ) : (
                <>
                  <i /> confirmed by your team.
                </>
              )}{" "}
              {laid.direction === "DOWN" ? "Below" : "To the right of"} a database is what it relies on
            </span>
          )}
        </p>
      }
    >
      <svg className="links" width={laid.w} height={laid.h} aria-hidden="true">
        {laid.lines.map(({ bridge, path, end, toward }) => (
          <g key={keyOf(bridge)} className={`link ${bridge.links.some(isGuess) ? "guess" : ""} bridge ${state(lit(bridge))}`}>
            <path d={path} />
            <path className="end" d={arrow(end, toward)} />
          </g>
        ))}
      </svg>
      {[...plans].map(([name, p]) => {
        const at = laid.boxes.get(name);
        return at && <Box key={name} name={name} at={at} plan={p} dim={!near(name)} color={areaColor(plan, databaseGroup(name))} setHot={setHot} enter={enter} />;
      })}
      {laid.lines.map(({ bridge: b, tag }) => {
        const all = carried(b, plan);
        const words = [...all.slice(0, mostNames).map((r) => `${r.column} to ${r.to}`), ...(all.length > mostNames ? [`and ${all.length - mostNames} more`] : [])];
        return (
          <a
            key={keyOf(b)}
            className={`carries ${state(lit(b))}`}
            style={{ left: tag.x, top: tag.y, width: tag.w, height: tag.h }}
            href={betweenHref(b.from, b.to)}
            draggable={false}
            aria-current={chosen && b.from === chosen.from && b.to === chosen.to ? "page" : undefined}
            aria-label={`${b.from} relies on ${b.to}: ${words.join(" ")}`}
            onPointerEnter={() => setHot(keyOf(b))}
            onPointerLeave={() => setHot(null)}
          >
            {all.slice(0, mostNames).map((r) => (
              <span key={`${r.column} ${r.to}`}>
                <strong>{r.column}</strong> <i>to {r.to}</i>{" "}
              </span>
            ))}
            {all.length > mostNames && <span>{words.at(-1)}</span>}
          </a>
        );
      })}
    </Canvas>
  );
}

function Box({
  name,
  at,
  plan,
  dim,
  color,
  setHot,
  enter,
}: {
  name: string;
  at: { x: number; y: number; w: number; h: number; cols: number };
  plan: Plan; // Of this database alone.
  dim: boolean;
  color: string;
  setHot: (name: string | null) => void;
  enter: (name: string) => void;
}) {
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return; // A new tab, as for any link.
    e.preventDefault();
    enter(name);
  };
  return (
    <section
      className={`database ${dim ? "dim" : ""} ${color}`}
      style={{ left: at.x, top: at.y, width: at.w, height: at.h }}
      data-database={name}
      onPointerEnter={() => setHot(name)}
      onPointerLeave={() => setHot(null)}
    >
      <h2>
        <Database aria-hidden="true" />
        <a href={mapHref(name)} draggable={false} onClick={open} onFocus={() => setHot(name)} onBlur={() => setHot(null)}>
          {name}
        </a>
        <small>{counted(plan, plan.tables.map((t) => t.id))}</small>
      </h2>
      <ul style={{ gridTemplateColumns: `repeat(${at.cols}, minmax(0, 1fr))` }}>
        {plan.areas.slice(0, most).map((a) => (
          <li key={a.id} className={areaColor(plan, a.id)}>
            {/* Tab moves between databases; the sidebar and each database's own map reach every group. */}
            <a href={areaHref(a.id)} data-area={a.id} title={a.name} tabIndex={-1} draggable={false}>
              <span>{a.name}</span>
              <small>{a.tables.length}</small>
            </a>
          </li>
        ))}
      </ul>
      {plan.areas.length > most && <p>and {plan.areas.length - most} more</p>}
    </section>
  );
}
