import type { Plan } from "./data";

const hues = 12;

/** The class that gives an area its colour. It follows the area's place in the file, so it stays the same between builds. */
export function areaColor(plan: Plan, id: string | undefined): string {
  const at = plan.areas.findIndex((a) => a.id === id);
  return at < 0 || (isLeftover(id) && plan.areas.length > 1) ? "hue-none" : `hue-${at % hues}`;
}

/** The area of tables that fit nowhere else, in one database or in one of several. */
export function isLeftover(id = ""): boolean {
  return id === "other-tables" || id.endsWith("/other-tables");
}
