import { useSyncExternalStore } from "react";

/** Addresses live after the #, so the site works on any static host without rewrite rules. */
export type Route = { at: "plan" } | { at: "look"; database?: string } | { at: "changes"; database?: string } | { at: "database"; id: string } | { at: "between"; from: string; to: string } | { at: "area"; id: string; table?: string } | { at: "table"; id: string; column?: string }
  | { at: "path"; id: string; to: string; choice: number };

/** The whole map, or on a map of several databases that of one. */
export const mapHref = (database?: string) => (database === undefined ? "#/" : `#/database/${encodeURIComponent(database)}`);

/** What one database relies on another for. */
export const betweenHref = (from: string, to: string) => `#/between/${encodeURIComponent(from)}/${encodeURIComponent(to)}`;

/** An area, with one of its tables picked if given. */
export const areaHref = (id: string, table?: string) =>
  `#/area/${encodeURIComponent(id)}${table ? `/${encodeURIComponent(table)}` : ""}`;
export const tableHref = (id: string, column?: string) =>
  `#/table/${encodeURIComponent(id)}${column ? `/${encodeURIComponent(column)}` : ""}`;

/** The way from one table to another; choice is which of the routes found. */
export const pathHref = (from: string, to: string, choice = 0) =>
  `#/path/${encodeURIComponent(from)}/${encodeURIComponent(to)}${choice ? `/${choice}` : ""}`;

const listHref = (list: string) => (database?: string) => `#/${list}${database === undefined ? "" : `/${encodeURIComponent(database)}`}`;
/** What is worth a second look, and what changed: everywhere, or in one database of several. */
export const lookHref = listHref("look");
export const changesHref = listHref("changes");

function parse(hash: string): Route {
  const [, at, raw, more, last] = hash.split("/");
  if (at === "look" || at === "changes" || ((at === "area" || at === "table" || at === "path" || at === "database" || at === "between") && raw)) {
    try {
      const id = decodeURIComponent(raw ?? "");
      const rest = more && decodeURIComponent(more);
      if (at === "look" || at === "changes") return id ? { at, database: id } : { at };
      if (at === "database") return { at, id };
      if (at === "between") return { at, from: id, to: rest ?? "" };
      if (at === "path") return { at, id, to: rest ?? "", choice: Number.parseInt(last ?? "0", 10) || 0 };
      return at === "table" ? { at, id, column: rest } : { at, id, table: rest };
    } catch {
      return { at: "plan" }; // A hand-edited address with a broken escape.
    }
  }
  return { at: "plan" };
}

const subscribe = (changed: () => void) => {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
};

export const currentRoute = () => parse(location.hash);

export function useRoute(): Route {
  return parse(useSyncExternalStore(subscribe, () => location.hash));
}
