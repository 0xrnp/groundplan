import { useSyncExternalStore } from "react";
import type { Table } from "./data";

/** A question the search box answers with a table, asked from anywhere on the page. */
export interface Ask {
  title: string;
  /** The tables that can be chosen, and why another one cannot. */
  among: Set<string>;
  whyNot: (table: Table) => string;
  choose: (table: Table) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();

export function askForTable(ask: Ask | null) {
  if (current === ask) return;
  current = ask;
  for (const l of listeners) l();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};

export const useAsk = () => useSyncExternalStore(subscribe, () => current);
