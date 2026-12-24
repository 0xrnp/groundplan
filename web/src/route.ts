import { useSyncExternalStore } from "react";

/** Addresses live after the #, so the site works on any static host without rewrite rules. */
export type Route = { at: "plan" } | { at: "look" } | { at: "changes" } | { at: "area"; id: string; table?: string } | { at: "table"; id: string; column?: string }
  | { at: "path"; id: string; to: string; choice: number };

/** An area, with one of its tables picked if given. */
export const areaHref = (id: string, table?: string) =>
  `#/area/${encodeURIComponent(id)}${table ? `/${encodeURIComponent(table)}` : ""}`;
export const tableHref = (id: string, column?: string) =>
  `#/table/${encodeURIComponent(id)}${column ? `/${encodeURIComponent(column)}` : ""}`;

/** The way from one table to another; choice is which of the routes found. */
export const pathHref = (from: string, to: string, choice = 0) =>
  `#/path/${encodeURIComponent(from)}/${encodeURIComponent(to)}${choice ? `/${choice}` : ""}`;

/** What is worth a second look in the whole database. */
export const lookHref = "#/look";
export const changesHref = "#/changes";

function parse(hash: string): Route {
  if (hash === lookHref) return { at: "look" };
  if (hash === changesHref) return { at: "changes" };
  const [, at, raw, more, last] = hash.split("/");
  if ((at === "area" || at === "table" || at === "path") && raw) {
    try {
      const id = decodeURIComponent(raw);
      const rest = more && decodeURIComponent(more);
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
