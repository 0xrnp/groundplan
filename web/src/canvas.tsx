import { Maximize, Minus, Plus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

interface Camera {
  x: number;
  y: number;
  k: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CanvasHandle {
  /** Zooms in until this part fills the view, for going into it. Back returns to the view before. */
  flyInto(part: Box): Promise<void>;
}

const furthest = 0.2;
const inset = { side: 28, bottom: 80 }; // Room for the toolbar below.
/** Room for the title above, which takes more lines when a lot is linked. */
const topOf = (el: Element) => Math.max(96, (el.parentElement?.querySelector<HTMLElement>(":scope > .title")?.offsetHeight ?? 0) - 6);
const pushNeeded = 0.5; // How much further than the limit a reader has to zoom to change level.

/** Where the reader left each drawing, so Back returns to it. */
const left = new Map<string, Camera>();

/** The pinch under way and the drawing it began on. It changes level once, however long it goes on. */
const pinch: { on?: Element; inward: boolean; over: boolean; watch: number } = { inward: false, over: true, watch: 0 };

function beganOn(el: Element, by: number): boolean {
  if (pinch.over || pinch.inward !== by > 1) pinch.on = el; // Turning back is a new one.
  pinch.inward = by > 1;
  pinch.over = false;
  // It is over after a pause, but a busy computer can stall for as long in the middle of one. So the time
  // is added up from the frames drawn, and a frame that took long counts as one that did not.
  let last = performance.now();
  let paused = 0;
  const look = () => {
    const now = performance.now();
    paused += Math.min(now - last, 34);
    last = now;
    if (paused > 450) pinch.over = true;
    else pinch.watch = requestAnimationFrame(look);
  };
  cancelAnimationFrame(pinch.watch);
  pinch.watch = requestAnimationFrame(look);
  return pinch.on === el;
}

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A surface to move around on: scroll or drag to pan, pinch or Ctrl-scroll to zoom, arrow keys and
 * + - 0 from the keyboard. Zooming on past either end goes to the level inside or outside this one.
 */
export function Canvas({
  size,
  home,
  target,
  cameFrom,
  readable,
  largest = 1,
  closest = 2,
  farBelow = 0.62,
  memory,
  label,
  tools,
  onMove,
  onZoomInto,
  onZoomOut,
  onPan,
  ref,
  children,
}: {
  size: { w: number; h: number };
  home?: Box; // What to centre on when everything does not fit.
  target?: Box; // Something picked on it, to keep in sight.
  cameFrom?: Box; // The part the reader is coming back out of.
  readable: number; // The smallest zoom it opens at,
  largest?: number; // and the largest, for a small drawing on a big screen.
  closest?: number; // How far in a reader can zoom.
  farBelow?: number; // Under this zoom, small text gives way to large names.
  memory: string; // Names this drawing, to find it as it was left.
  label: string;
  tools?: ReactNode;
  onMove?: (id: string, dx: number, dy: number) => void; // Dragging an element with data-move.
  onZoomInto?: (under: Element) => void;
  onZoomOut?: () => void;
  onPan?: () => void; // The drawing moved under the mouse, so whatever was pointed at no longer is.
  ref?: Ref<CanvasHandle>;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const cam = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const moving = useRef(0);
  const touched = useRef(false);
  const arrived = useRef(false);
  const flownFrom = useRef<Camera | "opening" | null>(null);
  const [zoom, setZoom] = useState(1);

  /** The zoom at which everything fits, and so the furthest out there is to go. */
  const fitting = useCallback(() => {
    const el = box.current;
    if (!el) return 1;
    return Math.min((el.clientWidth - inset.side * 2) / size.w, Math.max(120, el.clientHeight - topOf(el) - inset.bottom) / size.h);
  }, [size.w, size.h]);

  const place = useCallback(
    (c: Camera, free = false) => {
      const el = box.current;
      if (!el || !layer.current) return;
      // Always leave some of the drawing in sight.
      const k = free ? c.k : clamp(c.k, Math.min(furthest, fitting()), closest);
      const x = free ? c.x : clamp(c.x, 120 - size.w * k, el.clientWidth - 120);
      const y = free ? c.y : clamp(c.y, 120 - size.h * k, el.clientHeight - 120);
      cam.current = { x, y, k };
      layer.current.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
      el.style.setProperty("--grid", `${24 * k}px`);
      el.style.setProperty("--grid-x", `${x}px`);
      el.style.setProperty("--grid-y", `${y}px`);
      setZoom(k);
    },
    [size.w, size.h, closest, fitting],
  );

  const glide = useCallback(
    (to: Camera, ms = 280, free = false) =>
      new Promise<void>((done) => {
        cancelAnimationFrame(moving.current);
        if (still()) {
          place(to, free);
          return done();
        }
        const from = cam.current;
        const began = performance.now();
        const step = (now: number) => {
          const t = clamp((now - began) / ms, 0, 1);
          const e = 1 - (1 - t) ** 3;
          place({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e }, free);
          if (t < 1) moving.current = requestAnimationFrame(step);
          else done();
        };
        moving.current = requestAnimationFrame(step);
      }),
    [place],
  );

  const start = useCallback(
    (whole: boolean): Camera => {
      const el = box.current;
      if (!el) return cam.current;
      const w = el.clientWidth - inset.side * 2;
      const h = Math.max(120, el.clientHeight - topOf(el) - inset.bottom);
      const fit = Math.min(largest, fitting());
      const k = whole ? fit : Math.max(fit, readable);
      const mid = { x: inset.side + w / 2, y: topOf(el) + h / 2 };
      const centre =
        fit >= k || !home
          ? { x: size.w / 2, y: size.h / 2 }
          : { x: home.x + home.w / 2, y: home.y + Math.min(home.h, h / k) / 2 }; // The top of a tall table, not its middle.
      // Slide back when that leaves empty space on one side while the other side is cut off.
      const settle = (at: number, room: number, before: number, length: number) =>
        length <= room ? before + (room - length) / 2 : clamp(at, before + room - length, before);
      return {
        x: settle(mid.x - centre.x * k, w, inset.side, size.w * k),
        y: settle(mid.y - centre.y * k, h, topOf(el), size.h * k),
        k,
      };
    },
    [size.w, size.h, home, readable, largest, fitting],
  );

  const filling = useCallback((part: Box): Camera => {
    const el = box.current;
    if (!el) return cam.current;
    const k = Math.min(el.clientWidth / part.w, el.clientHeight / part.h);
    return { x: el.clientWidth / 2 - (part.x + part.w / 2) * k, y: el.clientHeight / 2 - (part.y + part.h / 2) * k, k };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flyInto: (part) => {
        flownFrom.current = touched.current ? cam.current : "opening";
        box.current?.classList.add("leaving");
        if (still()) return Promise.resolve();
        // Whatever interrupts the flight, going in must still happen.
        return Promise.race([glide(filling(part), 300, true), new Promise<void>((done) => setTimeout(done, 450))]);
      },
    }),
    [glide, filling],
  );

  // biome-ignore lint: where the reader came from only matters on arrival.
  useLayoutEffect(() => {
    const was = left.get(memory);
    touched.current = was !== undefined;
    const to = was ?? start(false);
    if (arrived.current) glide(to);
    else if (still()) place(to);
    else {
      // Come out of the part just left, or settle in from slightly further away.
      const el = box.current;
      const mid = { x: (el?.clientWidth ?? 0) / 2, y: (el?.clientHeight ?? 0) / 2 };
      const near = 0.9;
      place(cameFrom ? filling(cameFrom) : { x: mid.x - (mid.x - to.x) * near, y: mid.y - (mid.y - to.y) * near, k: to.k * near }, true);
      glide(to, cameFrom ? 420 : 260);
    }
    arrived.current = true;
    const el = box.current;
    if (!el) return;
    // The window or a panel changed: keep the opening view until the reader moves it.
    let width = el.clientWidth;
    let height = el.clientHeight;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width && el.clientHeight === height) return;
      [width, height] = [el.clientWidth, el.clientHeight];
      if (!touched.current && !flownFrom.current) glide(start(false));
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(moving.current);
      const view = flownFrom.current ?? (touched.current ? cam.current : "opening");
      if (view === "opening") left.delete(memory);
      else left.set(memory, view);
      flownFrom.current = null;
    };
  }, [place, start, memory]);

  // Bring what was picked into the middle when it is near an edge, or covered by the panel.
  const [tx, ty, tw, th] = [target?.x, target?.y, target?.w, target?.h];
  useEffect(() => {
    const el = box.current;
    if (!el || tx === undefined || ty === undefined || tw === undefined || th === undefined) return;
    const c = cam.current;
    const k = Math.max(c.k, 0.8); // Close enough to read it and its neighbours.
    const spot = { l: c.x + tx * c.k, r: c.x + (tx + tw) * c.k, t: c.y + ty * c.k, b: c.y + (ty + th) * c.k };
    const inside = spot.l > 40 && spot.r < el.clientWidth - 40 && spot.t > topOf(el) && spot.b < el.clientHeight - inset.bottom;
    touched.current = true;
    if (inside && k === c.k) return;
    glide({ x: el.clientWidth / 2 - (tx + tw / 2) * k, y: el.clientHeight / 2 - (ty + Math.min(th, 300) / 2) * k, k });
  }, [tx, ty, tw, th, glide]);

  const zoomAt = useCallback((x: number, y: number, by: number): Camera => {
    const c = cam.current;
    const k = clamp(c.k * by, Math.min(furthest, fitting()), closest);
    return { x: x - ((x - c.x) / c.k) * k, y: y - ((y - c.y) / c.k) * k, k };
  }, [closest, fitting]);

  const calls = useRef({ onMove, onZoomInto, onZoomOut, onPan });
  calls.current = { onMove, onZoomInto, onZoomOut, onPan };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const at = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // Zooming on after the limit, in one go, asks for the next level.
    let push = 0;
    let rest = 0;
    let gone = false;
    const pushOn = (by: number, under: Element) => {
      if (!beganOn(el, by)) return;
      const lowest = Math.max(furthest, start(true).k * 0.7);
      const beyond = by > 1 ? cam.current.k >= closest - 0.001 : cam.current.k <= lowest;
      clearTimeout(rest);
      rest = window.setTimeout(() => {
        push = 0;
      }, 450);
      push = beyond ? push + Math.log(by) : 0;
      if (gone || Math.abs(push) < pushNeeded) return;
      gone = true;
      if (push > 0) calls.current.onZoomInto?.(under);
      else calls.current.onZoomOut?.();
      window.setTimeout(() => {
        gone = false;
      }, 700);
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (flownFrom.current) {
        if (e.ctrlKey || e.metaKey) beganOn(el, e.deltaY < 0 ? 2 : 0.5);
        return; // On its way into a part; the rest of the gesture must not stop it.
      }
      touched.current = true;
      cancelAnimationFrame(moving.current);
      calls.current.onPan?.();
      const { x, y } = at(e);
      const unit = e.deltaMode === 1 ? 18 : 1; // Some mice report lines instead of pixels.
      if (e.ctrlKey || e.metaKey) {
        const by = Math.exp(-clamp(e.deltaY * unit, -60, 60) * 0.01);
        pushOn(by, e.target as Element);
        place(zoomAt(x, y, by));
      } else place({ ...cam.current, x: cam.current.x - e.deltaX * unit, y: cam.current.y - e.deltaY * unit });
    };
    const down = new Map<number, { x: number; y: number }>();
    let travelled = 0; // The furthest it got from where it was pressed, so a shaky click is still a click.
    let pressed = { x: 0, y: 0 };
    let item: HTMLElement | null = null;
    const press = (e: PointerEvent) => {
      if (e.button !== 0 || flownFrom.current) return;
      cancelAnimationFrame(moving.current);
      pressed = at(e);
      down.set(e.pointerId, pressed);
      travelled = 0;
      // A finger moves the whole drawing: tables are too close together to aim at.
      item = calls.current.onMove && e.pointerType !== "touch" ? (e.target as Element).closest<HTMLElement>("[data-move]") : null;
    };
    const move = (e: PointerEvent) => {
      const was = down.get(e.pointerId);
      if (!was) return;
      const now = at(e);
      travelled = Math.max(travelled, down.size > 1 ? 4 : Math.hypot(now.x - pressed.x, now.y - pressed.y));
      if (travelled < 4) return; // Still a click.
      if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
      el.classList.add("moving");
      if (item?.dataset.move) {
        calls.current.onMove?.(item.dataset.move, (now.x - was.x) / cam.current.k, (now.y - was.y) / cam.current.k);
        down.set(e.pointerId, now);
        return;
      }
      touched.current = true;
      const other = [...down].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const mid = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
        const by = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(was.x - other.x, was.y - other.y));
        const r = el.getBoundingClientRect();
        pushOn(by, document.elementFromPoint(mid.x + r.left, mid.y + r.top) ?? el);
        place(zoomAt(mid.x, mid.y, by));
      }
      const share = other ? 0.5 : 1;
      place({ ...cam.current, x: cam.current.x + (now.x - was.x) * share, y: cam.current.y + (now.y - was.y) * share });
      down.set(e.pointerId, now);
    };
    const lift = (e: PointerEvent) => {
      down.delete(e.pointerId);
      if (down.size === 0) {
        el.classList.remove("moving");
        item = null;
      }
    };
    const click = (e: MouseEvent) => {
      if (travelled >= 4) {
        e.preventDefault(); // It ended a drag; it was not meant for the link underneath.
        e.stopPropagation();
        travelled = 0;
      }
    };
    // Focusing a link scrolls it into view, which would shift the drawing under the camera.
    const scrolled = () => el.scrollTo(0, 0);
    const focused = (e: FocusEvent) => {
      const t = e.target as Element;
      if (flownFrom.current || !layer.current?.contains(t) || !t.matches(":focus-visible")) return;
      const r = t.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      if (r.left < b.left || r.right > b.right || r.top < b.top + topOf(el) || r.bottom > b.bottom - inset.bottom) {
        const c = cam.current;
        touched.current = true;
        glide({ ...c, x: c.x + (b.left + b.right - r.left - r.right) / 2, y: c.y + (b.top + b.bottom - r.top - r.bottom) / 2 });
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", lift);
    el.addEventListener("pointercancel", lift);
    el.addEventListener("click", click, true);
    el.addEventListener("scroll", scrolled);
    el.addEventListener("focusin", focused);
    return () => {
      clearTimeout(rest);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", lift);
      el.removeEventListener("pointercancel", lift);
      el.removeEventListener("click", click, true);
      el.removeEventListener("scroll", scrolled);
      el.removeEventListener("focusin", focused);
    };
  }, [place, glide, zoomAt, start, closest]);

  const step = (by: number) => {
    const el = box.current;
    if (!el || flownFrom.current) return;
    touched.current = true;
    glide(zoomAt(el.clientWidth / 2, el.clientHeight / 2, by));
  };
  const fit = () => {
    if (flownFrom.current) return;
    touched.current = false;
    glide(start(true));
  };
  const keys = (e: KeyboardEvent) => {
    if (e.target !== box.current || e.metaKey || e.ctrlKey || flownFrom.current) return;
    const by = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
    if (by) {
      touched.current = true;
      glide({ ...cam.current, x: cam.current.x + (by[0] ?? 0), y: cam.current.y + (by[1] ?? 0) });
    } else if (e.key === "+" || e.key === "=") step(1.25);
    else if (e.key === "-") step(0.8);
    else if (e.key === "0") fit();
    else return;
    e.preventDefault();
  };

  return (
    <>
      <div
        ref={box}
        className={zoom < farBelow ? "canvas far" : "canvas"}
        tabIndex={0}
        role="group"
        aria-label={`${label}. Arrow keys move, plus and minus zoom, zero shows everything.`}
        onKeyDown={keys}
      >
        <div ref={layer} className="layer" style={{ width: size.w, height: size.h }}>
          {children}
        </div>
      </div>
      <div className="toolbar">
        {tools}
        <div className="group">
          <button type="button" onClick={() => step(0.8)} disabled={zoom <= furthest} aria-label="Zoom out">
            <Minus />
          </button>
          <output aria-label="Zoom">{Math.round(zoom * 100)}%</output>
          <button type="button" onClick={() => step(1.25)} disabled={zoom >= closest} aria-label="Zoom in">
            <Plus />
          </button>
          <button type="button" onClick={fit} aria-label="Show everything">
            <Maximize />
          </button>
        </div>
      </div>
    </>
  );
}
