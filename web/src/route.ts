import { useSyncExternalStore } from "react";

/** Addresses live after the #, so the site works on any static host without rewrite rules. */
export type Route = { at: "plan" } | { at: "area"; id: string; table?: string } | { at: "table"; id: string; column?: string };

/** An area, with one of its tables picked if given. */
export const areaHref = (id: string, table?: string) =>
  `#/area/${encodeURIComponent(id)}${table ? `/${encodeURIComponent(table)}` : ""}`;
export const tableHref = (id: string, column?: string) =>
  `#/table/${encodeURIComponent(id)}${column ? `/${encodeURIComponent(column)}` : ""}`;

function parse(hash: string): Route {
  const [, at, raw, more] = hash.split("/");
  if ((at === "area" || at === "table") && raw) {
    try {
      const id = decodeURIComponent(raw);
      const rest = more && decodeURIComponent(more);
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
