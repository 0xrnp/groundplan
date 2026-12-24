import { askForTable } from "./ask";
import { label, type Plan, type Table } from "./data";
import { reachable } from "./path";
import { pathHref } from "./route";

/** Asks where to go from this table, and goes there. */
export function askForPath(from: Table, plan: Plan) {
  askForTable({
    title: `Path from ${label(from)} to`,
    among: reachable(from.id, plan),
    whyNot: (t) => (t.id === from.id ? "The path starts there. Choose a different table." : `No chain of links joins ${label(t)} to ${label(from)}.`),
    choose: (to) => {
      location.hash = pathHref(from.id, to.id);
    },
  });
}
