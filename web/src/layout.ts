import type { ELK as Elk, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import workerFile from "elkjs/lib/elk-worker.min.js?url";
import { isLeftover } from "./color";
import { type Area, innerLabel, label, outsideOf, type Plan, type Relation, shortType, type Table } from "./data";
import { textWidth } from "./measure";

export const head = 40;
export const line = 27;
const margin = 24;
const mostRows = 9;
const briefFrom = 45; // Past this many tables, a card only lists the columns that draw a line.

/**
 * The column of a key that says what it is about. In project_id > project_id, location_id > id the first
 * only repeats which project, as every key there does. Failing that, one that other keys do not share.
 */
export function telling(r: Relation, plan: Plan): string {
  const others = (plan.out.get(r.from) ?? []).filter((o) => o !== r);
  const weight = (c: string, i: number) => (r.toColumns[i] === c ? 0 : 2) + (others.some((o) => o.fromColumns.includes(c)) ? 0 : 1);
  return r.fromColumns.map((column, i) => ({ column, weight: weight(column, i) })).sort((a, b) => b.weight - a.weight)[0]?.column ?? "";
}

/** How much of each table a diagram shows. */
export type Detail = "names" | "keys" | "all";

/** One line on the diagram: a relation, or a view reading a table. */
interface Link {
  from: string;
  to: string;
  relation?: Relation;
}

export interface Row {
  column: string; // Or "reads", for a view and a table that is not on this diagram.
  type: string;
  isKey: boolean;
  points?: Relation;
  drawn: boolean; // A line on this diagram starts here.
  /** The table it points to, when that is not on this diagram. */
  away?: Table;
}

export interface Card {
  table: Table;
  name: string;
  outside?: string; // The database it is in, when that is another one.
  rows: Row[];
  hidden: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The name's size when zoomed out: as large as fits on one line. */
  far: number;
}

export interface Line extends Link {
  path: string;
  /** Where it starts and ends, and the way it leaves each table. */
  a: Point;
  z: Point;
  out: Point;
  back: Point;
}

export interface Drawing {
  cards: Card[];
  lines: Line[];
  w: number;
  h: number;
  apart?: number; // Where the tables without a line start.
}

let engine: { elk: Promise<Elk>; broken: Promise<never> } | undefined;

/** The layout engine is large and slow, so it loads on first use and runs in a worker. */
export async function layOut(graph: ElkNode): Promise<ElkNode> {
  if (!engine) {
    let fail: (why: Error) => void = () => {};
    // The engine never answers when its worker breaks, so that has to end the wait.
    const broken = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const elk = import("elkjs/lib/elk-api").then(
      ({ default: ELK }) =>
        new ELK({
          workerFactory: () => {
            const worker = new Worker(workerFile);
            worker.addEventListener("error", (e) => fail(new Error(e.message || "the layout worker did not start")));
            return worker;
          },
        }),
    );
    engine = { elk, broken };
  }
  const { elk, broken } = engine;
  try {
    return await Promise.race([elk.then((e) => e.layout(graph)), broken]);
  } catch (err) {
    engine = undefined; // Start afresh next time.
    throw err;
  }
}

function makeCard(table: Table, name: string, plan: Plan, drawn: Link[], detail: Detail, brief: boolean, quiet: boolean): Card {
  const read = new Set(drawn.filter((l) => !l.relation && l.from === table.id).map((l) => l.to));
  const here = new Set(drawn.map((l) => l.relation));
  const points = new Map<string, Relation>();
  const starts = new Set<string>();
  for (const r of plan.out.get(table.id) ?? []) {
    for (const c of r.fromColumns) if (!points.has(c) || here.has(r)) points.set(c, r);
    if (here.has(r)) starts.add(telling(r, plan));
  }
  const all = table.columns.flatMap<Row>((c) => {
    const r = points.get(c.name);
    const isKey = table.primaryKey.includes(c.name);
    const drawn = starts.has(c.name);
    if (detail === "keys" && !isKey && !r) return [];
    if (detail === "keys" && brief && !drawn && !(r && here.has(r))) return [];
    const away = r && !here.has(r) ? plan.table.get(r.to) : undefined;
    return [{ column: c.name, type: shortType(c.type), isKey, points: r, drawn, away }];
  });
  // A view has no keys of its own to show, but it does say where its rows come from.
  const reads = quiet
    ? []
    : (table.readsFrom ?? [])
        .filter((id) => !read.has(id))
        .slice(0, 5)
        .flatMap<Row>((id) => {
          const away = plan.table.get(id);
          return away ? [{ column: "reads", type: "", isKey: false, drawn: false, away }] : [];
        });
  let rows = detail === "names" ? [] : all;
  if (detail === "keys" && rows.length > mostRows) {
    // With too many, keep the ones that matter here. A column that starts a line always stays.
    const weight = (r: Row) => (r.isKey ? 2 : 0) + (r.drawn ? 3 : 0);
    const kept = new Set([...rows].sort((a, b) => weight(b) - weight(a)).slice(0, mostRows));
    rows = rows.filter((r) => r.drawn || kept.has(r));
  }
  // Beside the table a page is about, a neighbour only shows how it is linked.
  const hidden = detail === "names" || quiet ? 0 : table.columns.length - rows.length;
  if (detail !== "names") rows = [...rows, ...reads];
  const right = (r: Row) => (r.away ? textWidth(label(r.away), 13, 500) + 26 : textWidth(r.type, 12, 400, "mono"));
  const outside = outsideOf(table, plan);
  const heading = textWidth(name, 15, 600) + 58 + (outside ? textWidth(outside, 12, 500) + 26 : 0);
  const w = Math.max(detail === "names" ? 96 : 170, heading, ...rows.map((r) => textWidth(r.column, 14, 500) + right(r) + 62));
  const lines = rows.length + (hidden > 0 ? 1 : 0);
  const width = Math.ceil(Math.min(w, 420));
  const h = head + (lines > 0 ? lines * line + 8 : 0);
  const far = Math.floor(Math.min(h * 0.6, 32, (14 * (width - 26)) / textWidth(name, 14, 600)));
  return { table, name, outside, rows, hidden, x: 0, y: 0, w: width, h, far };
}

/**
 * Tables that only point to one other table. Half of them go to that table's right when there are
 * many, so a busy table sits in the middle of its details instead of beside one tall column.
 */
function pickRightSide(drawn: Link[]): Set<string> {
  const targets = new Map<string, Set<string>>();
  const pointedTo = new Set<string>();
  for (const r of drawn) {
    if (r.from === r.to) continue;
    targets.set(r.from, (targets.get(r.from) ?? new Set()).add(r.to));
    pointedTo.add(r.to);
  }
  const leaves = [...targets].flatMap(([from, to]) => (to.size === 1 && !pointedTo.has(from) ? [{ from, to: [...to][0] }] : []));
  const right = new Set<string>();
  for (const [, group] of Map.groupBy(leaves, (l) => l.to)) {
    if (group.length >= 5) for (let i = 1; i < group.length; i += 2) right.add(group[i]?.from ?? "");
  }
  return right;
}

export interface Point {
  x: number;
  y: number;
}

/** A line with straight runs and soft corners. */
export function softPath(points: Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let d = `M${first.x} ${first.y}`;
  rest.forEach((p, i) => {
    const next = rest[i + 1];
    const last = points[i];
    if (!next || !last) {
      d += `L${p.x} ${p.y}`;
      return;
    }
    const toward = (to: Point) => {
      const far = Math.hypot(to.x - p.x, to.y - p.y);
      const r = Math.min(10, far / 2);
      return far === 0 ? p : { x: p.x + ((to.x - p.x) / far) * r, y: p.y + ((to.y - p.y) / far) * r };
    };
    const a = toward(last);
    const b = toward(next);
    d += `L${a.x} ${a.y}Q${p.x} ${p.y} ${b.x} ${b.y}`;
  });
  return d;
}

/** Which way a line runs between two of its points: along one axis. */
export function way(from: Point, to: Point): Point {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  return Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) };
}

/** Crow's foot where many rows point from, a bar where one row is pointed to. */
export function endMarks({ a, z, out, back, relation }: Line): string {
  if (!relation) return "";
  const foot = relation.oneToOne
    ? ""
    : `M${a.x - 5 * out.y} ${a.y - 5 * out.x}L${a.x + 9 * out.x} ${a.y + 9 * out.y}L${a.x + 5 * out.y} ${a.y + 5 * out.x}`;
  return `${foot}M${z.x + 7 * back.x - 5 * back.y} ${z.y + 7 * back.y - 5 * back.x}L${z.x + 7 * back.x + 5 * back.y} ${z.y + 7 * back.y + 5 * back.x}`;
}

/** The line after someone moved one of its tables: a curve between the same two spots on them. */
export function follow(line: Line, from: Point | undefined, to: Point | undefined): Line {
  if (!from && !to) return line;
  const a = { x: line.a.x + (from?.x ?? 0), y: line.a.y + (from?.y ?? 0) };
  const z = { x: line.z.x + (to?.x ?? 0), y: line.z.y + (to?.y ?? 0) };
  const { out, back } = line;
  const reach = Math.max(36, Math.min(220, Math.hypot(z.x - a.x, z.y - a.y) / 2));
  const path = `M${a.x} ${a.y}C${a.x + out.x * reach} ${a.y + out.y * reach} ${z.x + back.x * reach} ${z.y + back.y * reach} ${z.x} ${z.y}`;
  return { ...line, a, z, path };
}

type Direction = "RIGHT" | "DOWN";

/**
 * Lays out the tables with these IDs. Tables shown by name alone are wide and flat, so the best
 * direction depends on the links: it tries both and keeps the one that shows larger in the room given.
 */
export async function draw(
  ids: string[],
  plan: Plan,
  detail: Detail,
  room: { w: number; h: number },
  { focus, inside, steps }: { focus?: string; inside?: string; steps?: Relation[] }, // The table, group or path the page is about.
): Promise<Drawing> {
  const across = await arrange(ids, plan, detail, "RIGHT", room, focus, inside, steps);
  const scale = (d: Drawing) => Math.min(room.w / d.w, room.h / d.h);
  if (detail !== "names" || focus || steps || scale(across) >= 1) return across;
  const down = await arrange(ids, plan, detail, "DOWN", room, undefined, inside);
  return scale(down) > scale(across) ? down : across;
}

async function arrange(
  ids: string[],
  plan: Plan,
  detail: Detail,
  direction: Direction,
  room: { w: number; h: number },
  focus?: string,
  inside?: string,
  steps?: Relation[],
): Promise<Drawing> {
  const shown = new Set(ids);
  const drawn: Link[] = ids
    .flatMap<Link>((id) => [
      ...(plan.out.get(id) ?? []).map((relation) => ({ from: id, to: relation.to, relation })),
      ...(plan.table.get(id)?.readsFrom ?? []).map((to) => ({ from: id, to })),
    ])
    // A page about one table only draws the lines that touch it.
    .filter((l) => shown.has(l.to) && (!focus || l.from === focus || l.to === focus))
    .filter((l) => !steps || (l.relation !== undefined && steps.includes(l.relation)));
  const brief = ids.length > briefFrom;
  const cards = ids
    .flatMap((id) => plan.table.get(id) ?? [])
    .map((t) => {
      const beside = steps !== undefined || (focus !== undefined && t.id !== focus);
      return makeCard(t, t.area === inside ? innerLabel(t, plan) : label(t), plan, drawn, detail, beside || (!focus && brief), beside && detail === "keys");
    });
  const right = focus || steps ? new Set<string>() : pickRightSide(drawn);
  const order = new Map(ids.map((id, i) => [id, i]));
  // Whether a line is drawn from what it points to, back to the table that has the column.
  const flips = (l: Link) => (steps ? (order.get(l.from) ?? 0) > (order.get(l.to) ?? 0) : right.has(l.from));
  const startOf = ({ from, relation }: Link) => (relation && detail !== "names" ? `${from}|${telling(relation, plan)}` : `${from}|head`);
  const edges = drawn.map<ElkExtendedEdge>((l, i) =>
    flips(l)
      ? { id: String(i), sources: [`${l.to}|in-right`], targets: [`${startOf(l)}|left`] }
      : { id: String(i), sources: [startOf(l)], targets: [`${l.to}|in`] },
  );
  const linked = new Set(drawn.flatMap((l) => [l.from, l.to]));
  // Links leave a table on its far side and arrive on its near side: right and left, or bottom and top.
  const sideways = direction === "RIGHT";
  const port = (id: string, c: Card, near: boolean, y = head / 2) => ({
    id,
    x: sideways ? (near ? 0 : c.w) : c.w / 2,
    y: sideways ? y : near ? 0 : c.h,
    width: 0,
    height: 0,
    layoutOptions: { "elk.port.side": sideways ? (near ? "WEST" : "EAST") : near ? "NORTH" : "SOUTH" },
  });
  const tight = detail === "names";
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.layered.spacing.nodeNodeBetweenLayers": tight ? "60" : focus ? "64" : "84",
      "elk.spacing.nodeNode": tight || focus ? "16" : "26",
      "elk.spacing.componentComponent": tight ? "36" : "56",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "11",
      "elk.layered.spacing.edgeNodeBetweenLayers": "26",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
      "elk.layered.compaction.postCompaction.strategy": "EDGE_LENGTH",
      "elk.aspectRatio": String(room.w / room.h),
      "elk.padding": `[top=${margin},left=${margin},bottom=${margin},right=${margin}]`,
    },
    children: cards
      .filter((c) => linked.has(c.table.id))
      .map<ElkNode>((c) => {
        const start = (id: string, y?: number) => [port(id, c, false, y), port(`${id}|left`, c, true, y)];
        return {
          id: c.table.id,
          width: c.w,
          height: c.h,
          layoutOptions: { "elk.portConstraints": "FIXED_POS" },
          ports: [
            port(`${c.table.id}|in`, c, true),
            port(`${c.table.id}|in-right`, c, false),
            ...start(`${c.table.id}|head`),
            ...c.rows.flatMap((r, i) => (r.type ? start(`${c.table.id}|${r.column}`, head + 4 + i * line + line / 2) : [])),
          ],
        };
      }),
    edges,
  };
  const lay = () =>
    layOut(graph).catch((err: unknown) => {
      // Some drawings trip the engine's last tightening step ("Invalid hitboxes"). Without it they are a little wider.
      console.warn("groundplan: drawing again without compaction", err);
      return layOut({ ...graph, layoutOptions: { ...graph.layoutOptions, "elk.layered.compaction.postCompaction.strategy": "NONE" } });
    });
  const laid: ElkNode = linked.size > 0 ? await lay() : { id: "root", width: 0, height: 0 };
  const at = new Map(laid.children?.map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]));

  // Tables without a line go in rows underneath, out of the way of the ones that have them.
  const alone = cards.filter((c) => !linked.has(c.table.id));
  const height = laid.height ?? 0;
  let w = laid.width ?? 0;
  let h = height;
  if (alone.length > 0) {
    const rowEnd = Math.max(w, Math.min(room.w, 1200)) - margin;
    let x = margin;
    let y = height + (height > 0 ? margin : 0) + 40;
    let tallest = 0;
    for (const c of alone) {
      if (x > margin && x + c.w > rowEnd) {
        x = margin;
        y += tallest + 26;
        tallest = 0;
      }
      at.set(c.table.id, { x, y });
      x += c.w + 26;
      w = Math.max(w, x + margin - 26);
      tallest = Math.max(tallest, c.h);
    }
    h = y + tallest + margin;
  }
  return {
    w,
    h,
    apart: alone.length > 0 ? height + (height > 0 ? margin : 0) : undefined,
    cards: cards.map((c) => ({ ...c, ...at.get(c.table.id) })),
    lines: (laid.edges ?? []).flatMap((e) => {
      const link = drawn[Number(e.id)];
      const s = e.sections?.[0];
      if (!link || !s) return [];
      const points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      if (flips(link)) points.reverse(); // Lines always run from the column to what it points to.
      const [a, next] = points;
      const [prev, z] = points.slice(-2);
      if (!a || !next || !prev || !z) return [];
      return [{ ...link, path: softPath(points), a, z, out: way(a, next), back: way(z, prev) }];
    }),
  };
}

export const cell = { w: 288, h: 212 };
export const tile = { w: 256, h: 180 };

export interface Placed {
  area: Area;
  col: number;
  row: number;
  x: number;
  y: number;
}

/**
 * Puts the areas on a grid with linked ones close together: the most linked area goes in the middle,
 * then each next one takes the free cell nearest to the areas it is linked to.
 */
export function placeAreas(plan: Plan, aspect: number): { placed: Placed[]; w: number; h: number } {
  const n = plan.areas.length;
  const cols = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * aspect * cell.h) / cell.w))));
  const rows = Math.ceil(n / cols);
  const free = Array.from({ length: cols * rows }, (_, i) => ({ col: i % cols, row: Math.floor(i / cols) }));
  const spot = new Map<string, { col: number; row: number }>();
  const pull = (a: Area, b: string) => Math.sqrt(plan.areaLinks.get(a.id)?.get(b) ?? 0);
  const total = (a: Area) => [...(plan.areaLinks.get(a.id)?.values() ?? [])].reduce((s, v) => s + v, 0);
  // Leftovers belong together by accident, so they take whatever cell is left at the end.
  const leftovers = plan.areas.filter((a) => isLeftover(a.id));
  const waiting = plan.areas.filter((a) => !isLeftover(a.id)).sort((a, b) => total(b) - total(a));
  while (waiting.length > 0) {
    let next = 0;
    let strongest = -1;
    waiting.forEach((a, i) => {
      let s = 0;
      for (const id of spot.keys()) s += pull(a, id);
      if (s > strongest) [next, strongest] = [i, s];
    });
    const area = waiting.splice(next, 1)[0];
    if (!area) break;
    let best = 0;
    let least = Number.POSITIVE_INFINITY;
    free.forEach((f, i) => {
      let cost = 0.6 * Math.hypot(f.col - (cols - 1) / 2, f.row - (rows - 1) / 2);
      for (const [id, s] of spot) cost += pull(area, id) * Math.hypot(f.col - s.col, f.row - s.row);
      if (cost < least) [best, least] = [i, cost];
    });
    const f = free.splice(best, 1)[0];
    if (f) spot.set(area.id, f);
  }
  for (const a of leftovers) {
    const f = free.pop();
    if (f) spot.set(a.id, f);
  }
  const placed = plan.areas.flatMap((area) => {
    const s = spot.get(area.id);
    return s ? [{ area, ...s, x: s.col * cell.w + (cell.w - tile.w) / 2, y: s.row * cell.h + (cell.h - tile.h) / 2 }] : [];
  });
  return { placed, w: cols * cell.w, h: rows * cell.h };
}
