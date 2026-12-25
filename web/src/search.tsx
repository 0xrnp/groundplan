import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Search as SearchIcon } from "lucide-react";
import { askForTable, useAsk } from "./ask";
import { areaColor } from "./color";
import { label, outsideOf, type Plan, plural, type Table } from "./data";
import { tableHref } from "./route";

interface Hit {
  table: Table;
  column?: string;
}

const most = 40;

/** How well a word matches a name: whole, start, start of a later word, or anywhere. */
function rank(name: string, word: string): number {
  const at = name.indexOf(word);
  if (at < 0) return 0;
  return name.length === word.length ? 100 : at === 0 ? 60 : /[_.]/.test(name[at - 1] ?? "") ? 40 : 20;
}

/**
 * Every word has to match, in any order: "invoice payment" finds invoices_payment_requests. For a
 * column, some words may match its table instead: "invoices customer" finds invoices.customer_id.
 */
function search(plan: Plan, text: string): { hits: Hit[]; total: number } {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { hits: [], total: 0 };
  const scored: { hit: Hit; score: number }[] = [];
  for (const table of plan.tables) {
    const weight = Math.log2(1 + (plan.pointedBy.get(table.id) ?? 0));
    const own = words.map((w) => rank(label(table).toLowerCase(), w));
    if (own.every(Boolean)) scored.push({ hit: { table }, score: 100 + Math.min(...own) + weight });
    for (const c of table.columns) {
      const col = words.map((w) => rank(c.name.toLowerCase(), w));
      if (col.some(Boolean) && col.every((r, i) => r || own[i])) {
        scored.push({ hit: { table, column: c.name }, score: Math.max(...col) + weight });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return { hits: scored.slice(0, most).map((s) => s.hit), total: scored.length };
}

export function Search({ plan }: { plan: Plan }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  // Asked for a table, it offers only the ones that would do, and no columns.
  const ask = useAsk();
  const { hits, total, unfit } = useMemo(() => {
    if (!ask) return { ...search(plan, text), unfit: undefined };
    const tables = { ...plan, tables: plan.tables.map((t) => ({ ...t, columns: [] })) };
    const fit = search({ ...tables, tables: tables.tables.filter((t) => ask.among.has(t.id)) }, text);
    return { ...fit, unfit: fit.total === 0 ? search(tables, text).hits[0]?.table : undefined };
  }, [plan, text, ask]);
  const title = ask?.title ?? "Find a table or column";

  const open = () => {
    setText("");
    setAt(0);
    dialog.current?.showModal();
  };
  useEffect(() => {
    const press = (e: globalThis.KeyboardEvent) => {
      const typing = (e.target as Element | null)?.closest?.("input, textarea, [contenteditable]");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        if (!dialog.current?.open) open();
      }
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  useEffect(() => {
    if (!ask) return;
    setText("");
    setAt(0);
    dialog.current?.showModal();
  }, [ask]);
  const choose = ({ table, column }: Hit) => {
    dialog.current?.close(); // First, since closing also takes back the question.
    if (ask) ask.choose(table);
    else location.hash = tableHref(table.id, column);
  };

  const keys = (e: KeyboardEvent) => {
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) {
      e.preventDefault();
      const next = Math.max(0, Math.min(hits.length - 1, at + move));
      setAt(next);
      document.getElementById(`hit-${next}`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && hits[at]) {
      e.preventDefault();
      choose(hits[at]);
    }
  };

  return (
    <>
      <button type="button" className="find" onClick={open}>
        <SearchIcon aria-hidden="true" />
        <span>Find a table or column</span>
        <kbd>/</kbd>
      </button>
      {/* biome-ignore lint: a click on the backdrop closes it; Escape does the same from the keyboard. */}
      <dialog ref={dialog} className="search" aria-label={title} onClose={() => askForTable(null)} onClick={(e) => e.target === dialog.current && dialog.current.close()}>
        {ask && <h2>{ask.title}</h2>}
        <input
          type="text"
          aria-label={title}
          placeholder={ask ? "Type a table's name" : "customer, order_id, …"}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls="hits"
          aria-activedescendant={hits[at] ? `hit-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={keys}
        />
        <p role="status">
          {text.trim() === ""
            ? "Type part of a name."
            : total === 0
              ? unfit && ask
                ? ask.whyNot(unfit)
                : `No table${ask ? "" : " or column"} matches “${text.trim()}”.`
              : total > most
                ? `The best ${most} of ${plural(total, "match", "matches")}.`
                : plural(total, "match", "matches")}
        </p>
        <ul id="hits" role="listbox" aria-label="Matches">
          {hits.map(({ table, column }, i) => (
            <li
              key={`${table.id}.${column ?? ""}`}
              id={`hit-${i}`}
              role="option"
              aria-selected={i === at}
              className={areaColor(plan, table.area)}
            >
              <a href={tableHref(table.id, column)} tabIndex={-1} onClick={(e) => {
                  if (!ask && (e.metaKey || e.ctrlKey || e.shiftKey)) {
                    dialog.current?.close(); // It opens in a new tab, as for any link.
                    return;
                  }
                  e.preventDefault();
                  choose({ table, column });
                }}
                onPointerMove={() => setAt(i)}
              >
                <strong>{label(table)}</strong>
                {column && <span>{column}</span>}
                <small>{outsideOf(table, plan) ?? plan.area.get(table.area)?.name}</small>
              </a>
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
