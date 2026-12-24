import type { Plan } from "./data";

const hues = 12;

/** The class that gives an area its colour. It follows the area's place in the file, so it stays the same between builds. */
export function areaColor(plan: Plan, id: string | undefined): string {
  const at = plan.areas.findIndex((a) => a.id === id);
  return at < 0 || id === "other-tables" ? "hue-none" : `hue-${at % hues}`;
}
