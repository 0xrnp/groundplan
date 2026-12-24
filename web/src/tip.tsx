import { type PointerEvent, type RefObject, useMemo, useRef } from "react";

/**
 * A label that follows the mouse. It writes to the page directly, because drawing a thousand tables
 * again on every mouse move would be slow. It repeats what the sidebar and panel already say.
 */
export function useTip() {
  const box = useRef<HTMLDivElement>(null);
  const over = useMemo(
    () => (text: string, more?: string) => ({
      onPointerMove: (e: PointerEvent) => {
        const el = box.current;
        if (!el || e.pointerType !== "mouse") return;
        el.replaceChildren(text, ...(more ? [Object.assign(document.createElement("small"), { textContent: more })] : []));
        el.style.display = "block";
        const x = Math.min(e.clientX + 14, innerWidth - el.offsetWidth - 12);
        const y = e.clientY + 18 + el.offsetHeight > innerHeight ? e.clientY - el.offsetHeight - 10 : e.clientY + 18;
        el.style.translate = `${x}px ${y}px`;
      },
      onPointerLeave: () => {
        if (box.current) box.current.style.display = "none";
      },
    }),
    [],
  );
  const hide = useMemo(
    () => () => {
      if (box.current) box.current.style.display = "none";
    },
    [],
  );
  return { box, over, hide };
}

export type Over = ReturnType<typeof useTip>["over"];

export const Tip = ({ box }: { box: RefObject<HTMLDivElement | null> }) => <div ref={box} className="tip" aria-hidden="true" />;
