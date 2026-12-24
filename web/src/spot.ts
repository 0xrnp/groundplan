import { useSyncExternalStore } from "react";

/** What the reader is pointing at, shared by the diagram and the panel so each lights up the other. */
export interface Spot {
  table: string;
  column?: string; // Only the links of this column,
  links?: string[]; // or only these, each by its columns and target. Without either, every link.
}

export const linkName = (columns: string[]) => columns.join("\n");

let current: Spot | null = null;
const listeners = new Set<() => void>();

export function setSpot(next: Spot | null) {
  if (current?.table === next?.table && current?.column === next?.column && current?.links?.join() === next?.links?.join()) return;
  current = next;
  for (const l of listeners) l();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

export const useSpot = () => useSyncExternalStore(subscribe, () => current);

/** Props that point at something while the mouse or focus is on it. */
export const pointsAt = (spot: Spot) => ({
  onPointerEnter: () => setSpot(spot),
  onPointerLeave: () => setSpot(null),
});
