import { Database, Eye, KeyRound, Link2, RotateCcw, Table2 } from "lucide-react";
import { type CSSProperties, memo, type MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Canvas } from "./canvas";
import { areaColor } from "./color";
import { isView, label, type Plan, plural, type Relation, isGuess, whyOf } from "./data";
import { type Card, type Detail, type Drawing, draw, endMarks, follow, type Line, type Point } from "./layout";
import { areaHref, mapHref, tableHref } from "./route";
import { linkName, pointsAt, setSpot, type Spot, useSpot } from "./spot";
import { type Over, Tip, useTip } from "./tip";

const details: { id: Detail; name: string }[] = [
  { id: "names", name: "Names" },
  { id: "keys", name: "Keys" },
  { id: "all", name: "All columns" },
];

/** What each kind of page last showed: an area opens with names, a table with its keys. */
const lastDetail: Record<"area" | "table", Detail> = { area: "names", table: "keys" };

/** Tables the reader has dragged, by drawing, for as long as the page is open. */
const dragged = new Map<string, Map<string, Point>>();
const nothing: ReadonlyMap<string, Point> = new Map();

function explain(plan: Plan, from: string, to: string, r: Relation | undefined): [string, string?] {
  const name = (id: string) => {
    const t = plan.table.get(id);
    return t ? label(t) : id;
  };
  if (!r) return [`${name(from)} reads ${name(to)}`];
  const text = `${name(from)}.${r.fromColumns.join(" + ")} points to ${name(to)}.${r.toColumns.join(" + ")}`;
  return r.certainty === "declared" ? [text] : [text, whyOf(r)];
}

function isAt(l: Line, spot: Spot): boolean {
  if (!spot.column && !spot.links) return l.from === spot.table || l.to === spot.table;
  if (l.from !== spot.table) return false;
  if (spot.links) return spot.links.includes(nameOf(l));
  return l.relation?.fromColumns.includes(spot.column ?? "") ?? false;
}

/** What tells a line apart from the others that leave the same table. */
const nameOf = (l: Line) => (l.relation ? `${linkName(l.relation.fromColumns)}>${l.to}` : `reads ${l.to}`);

/**
 * The tables with these IDs and the lines between them. With focus, a page about one table and its
 * neighbours; with picked, one table of an area that the reader has opened beside the diagram.
 */
export function Erd({
  ids,
  plan,
  focus,
  picked,
  area,
  steps,
  name,
}: {
  ids: string[];
  plan: Plan;
  focus?: string;
  picked?: string;
  area?: string;
  steps?: Relation[]; // Only these links: a path from the first table to the last.
  name: string;
}) {
  const kind = focus || steps ? "table" : "area";
  const [detail, setDetail] = useState<Detail>(lastDetail[kind]);
  const tip = useTip();
  // The last drawing stays up until the next is ready, so tables can glide from one to the other.
  const [result, setResult] = useState<{ drawing?: Drawing; failed?: boolean; focus?: string; detail: Detail; memory: string }>();
  const [moved, setMoved] = useState<ReadonlyMap<string, Point>>(nothing);
  const pointed = useSpot();
  const key = ids.join("\n");

  useEffect(() => {
    let stale = false;
    const memory = `${focus ?? ""} ${steps ? "path" : ""} ${detail} ${plan.factsOnly ? "facts" : ""} ${key}`;
    // The room left beside the sidebar and panel, under the title and above the toolbar.
    const room = { w: Math.max(320, innerWidth - (focus || steps ? 712 : 320)), h: Math.max(240, innerHeight - 176) };
    draw(key.split("\n"), plan, detail, room, { focus, inside: focus ? undefined : area, steps }).then(
      (drawing) => {
        if (stale) return;
        setMoved(dragged.get(memory) ?? nothing);
        setResult({ drawing, focus, detail, memory });
      },
      (err: unknown) => {
        console.error("groundplan: could not lay out the diagram", err);
        if (!stale) setResult({ failed: true, detail, memory });
      },
    );
    return () => {
      stale = true;
      setSpot(null);
    };
  }, [key, plan, detail, focus, area, steps]);

  const drawing = result?.drawing;
  const memory = result?.memory ?? "";
  const main = picked ?? result?.focus;
  // The panel also lists tables that are not on this diagram; pointing at those changes nothing here.
  const spot = pointed && drawing?.cards.some((c) => c.table.id === pointed.table) ? pointed : null;
  const single = spot !== null && (spot.column !== undefined || spot.links !== undefined);
  const lines = useMemo(() => drawing?.lines.map((l) => follow(l, moved.get(l.from), moved.get(l.to))) ?? [], [drawing, moved]);
  const near = useMemo(() => {
    const at: Spot | null = spot ?? (picked ? { table: picked } : null);
    if (!at) return null;
    const s = new Set([at.table]);
    for (const l of lines) if (isAt(l, at)) s.add(l.from).add(l.to);
    return s;
  }, [spot, picked, lines]);
  const size = useMemo(() => ({ w: drawing?.w ?? 1, h: drawing?.h ?? 1 }), [drawing]);
  const home = drawing?.cards.find((c) => c.table.id === result?.focus) ?? drawing?.cards[0];
  const target = picked ? drawing?.cards.find((c) => c.table.id === picked) : undefined;

  const move = useCallback(
    (id: string, dx: number, dy: number) =>
      setMoved((was) => {
        const next = new Map(was);
        const at = was.get(id) ?? { x: 0, y: 0 };
        next.set(id, { x: at.x + dx, y: at.y + dy });
        dragged.set(memory, next);
        return next;
      }),
    [memory],
  );
  const tidy = () => {
    dragged.delete(memory);
    setMoved(nothing);
  };
  const leave = () => {
    location.hash = steps ? tableHref(ids[0] ?? "") : area ? areaHref(area, focus) : mapHref(plan.within);
  };

  const levels = (
    <div className="group" role="group" aria-label="What each table shows">
      {details.map((d) => (
        <button
          key={d.id}
          type="button"
          aria-pressed={detail === d.id}
          onClick={() => {
            lastDetail[kind] = d.id;
            setDetail(d.id);
          }}
        >
          {d.name}
        </button>
      ))}
    </div>
  );
  if (result?.failed) {
    return (
      <>
        <p className="wait" role="alert">
          This diagram could not be drawn. Try showing more or less of each table; the sidebar still lists them all.
        </p>
        <div className="toolbar">{levels}</div>
      </>
    );
  }
  if (!drawing) {
    return (
      <p className="wait late" role="status">
        Drawing {plural(ids.length, "table")}
      </p>
    );
  }
  // A table of another group opens in its own.
  const hrefOf = (id: string) => (focus || steps ? tableHref(id) : areaHref(plan.table.get(id)?.area ?? "", id));
  const onPaper = (e: MouseEvent) => {
    // A click on empty paper lets go of the picked table.
    if (picked && area && !(e.target as Element).closest("a")) location.hash = areaHref(area);
  };
  return (
    <>
      <Canvas
        size={size}
        home={home}
        target={target}
        memory={memory}
        farBelow={0.4}
        readable={steps ? 0.5 : result?.detail === "names" ? 0.55 : result?.focus ? 0.64 : 0.76}
        largest={1.1}
        label={`Diagram of ${name}`}
        onMove={move}
        onPan={() => {
          setSpot(null);
          tip.hide();
        }}
        onZoomOut={focus || steps ? leave : () => (location.hash = mapHref(plan.within))}
        onZoomInto={(under) => {
          const id = under.closest<HTMLElement>("[data-table]")?.dataset.table;
          if (id && id !== focus) location.hash = tableHref(id);
        }}
        tools={
          <>
            {levels}
            <Legend drawing={drawing} />
            {moved.size > 0 && (
              <button type="button" className="tidy" onClick={tidy}>
                <RotateCcw aria-hidden="true" /> Tidy up
              </button>
            )}
          </>
        }
      >
        {/* biome-ignore lint: Escape and the panel's close button do the same from the keyboard. */}
        <div className="paper" onClick={onPaper} />
        <svg key={memory} className="links" width={drawing.w} height={drawing.h} aria-hidden="true">
          {lines.map((l) => {
            const { from, to, relation: r } = l;
            const at = spot ?? (main ? { table: main } : null);
            const on = at ? isAt(l, at) : steps !== undefined;
            const type = !r ? "reads" : isGuess(r) ? "guess" : "";
            return (
              <g
                key={`${from}.${r?.fromColumns.join()}>${to}`}
                className={`link ${type} ${on ? `lit ${areaColor(plan, plan.table.get(to)?.area)}` : near ? "dim" : ""} ${on && single ? "one" : ""}`}
              >
                <path d={l.path} />
                <LineReach line={l} tip={tip.over(...explain(plan, from, to, r))} />
                <path className="end" d={endMarks(l)} />
                {on && single && <path className="pulse" d={l.path} />}
              </g>
            );
          })}
        </svg>
        {drawing.apart !== undefined && drawing.cards.length > 1 && (
          <p className="apart" style={{ left: 24, top: drawing.apart }}>
            Not linked to the tables shown here
          </p>
        )}
        {drawing.cards.map((c) => (
          <CardView
            key={c.table.id}
            card={c}
            by={moved.get(c.table.id)}
            plan={plan}
            href={hrefOf(c.table.id)}
            current={c.table.id === main || (steps !== undefined && (c.table.id === ids[0] || c.table.id === ids.at(-1)))}
            dim={near === null || near.has(c.table.id) ? "" : spot ? "dim" : "soft"}
            spotted={spot?.table === c.table.id ? spot.column : undefined}
          />
        ))}
      </Canvas>
      <Tip box={tip.box} />
    </>
  );
}

/** A wide unseen line over a thin one. Lines share their way, so pointing at one has to single it out. */
function LineReach({ line, tip }: { line: Line; tip: ReturnType<Over> }) {
  const { onPointerEnter, onPointerLeave } = pointsAt({ table: line.from, links: [nameOf(line)] });
  return (
    <path
      className="reach"
      d={line.path}
      onPointerEnter={onPointerEnter}
      onPointerMove={tip.onPointerMove}
      onPointerLeave={() => {
        onPointerLeave();
        tip.onPointerLeave();
      }}
    />
  );
}

function Legend({ drawing }: { drawing: Drawing }) {
  const has = (test: (l: Line) => boolean) => drawing.lines.some(test);
  return (
    <p className="legend">
      {has((l) => l.relation !== undefined && !isGuess(l.relation)) && (
        <span>
          <i /> {has((l) => l.relation?.certainty === "confirmed") ? "foreign key, or confirmed by your team" : "foreign key"}
        </span>
      )}
      {has((l) => l.relation !== undefined && isGuess(l.relation)) && (
        <span>
          <i className="guess" /> found by groundplan
        </span>
      )}
      {has((l) => !l.relation) && (
        <span>
          <i className="reads" /> view reads
        </span>
      )}
    </p>
  );
}

/** Remembered, because pointing at one table must not redraw a hundred others. */
const CardView = memo(function CardView({
  card: { table, name, outside, rows, hidden, x, y, w, h, far },
  by,
  plan,
  href,
  current,
  dim,
  spotted,
}: {
  card: Card;
  by?: Point; // How far the reader has dragged it.
  plan: Plan;
  href: string;
  current: boolean;
  dim: "" | "dim" | "soft";
  spotted?: string; // The column being pointed at.
}) {
  const Kind = outside ? Database : isView(table) ? Eye : Table2;
  const at = pointsAt({ table: table.id });
  return (
    <a
      className={`card ${outside ? "outside" : ""} ${current ? "focus" : ""} ${dim} ${areaColor(plan, table.area)}`}
      style={{ left: x + (by?.x ?? 0), top: y + (by?.y ?? 0), width: w, height: h }}
      href={href}
      data-table={table.id}
      data-move={table.id}
      aria-current={current ? "page" : undefined}
      draggable={false}
      {...at}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && at.onPointerEnter()} // Not when focus only came back here.
      onBlur={at.onPointerLeave}
    >
      <strong>
        <Kind aria-label={outside ? "Table in another database" : isView(table) ? "View" : "Table"} />
        <span style={{ "--far": `${far}px` } as CSSProperties}>{name}</span>
        {outside && <small className="outside-of">{outside}</small>}
      </strong>
      {rows.length + hidden > 0 && (
        <span className="rows">
          {rows.map((r) => (
            <span
              key={`${r.column} ${r.type ? "" : r.away?.id}`}
              className={`row ${r.points && spotted === r.column ? "spotted" : ""}`}
              onPointerEnter={() => r.points && setSpot({ table: table.id, column: r.column })}
              onPointerLeave={() => r.points && setSpot({ table: table.id })}
            >
              {r.isKey ? <KeyRound className="key" aria-label="Key" /> : r.points ? <Link2 aria-label="Link" /> : r.type ? <i /> : <Eye />}
              <span>{r.column}</span>
              {r.away ? (
                <em className={`${areaColor(plan, r.away.area)} ${r.points && isGuess(r.points) ? "guess" : ""}`}>{label(r.away)}</em>
              ) : (
                <code>{r.type}</code>
              )}
            </span>
          ))}
          {hidden > 0 && <span className="row rest">{rows.length > 0 ? `${hidden} more columns` : plural(hidden, "column")}</span>}
        </span>
      )}
    </a>
  );
});
