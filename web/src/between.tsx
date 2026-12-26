import { Answer } from "./answer";
import { ChevronUp, X } from "lucide-react";
import { type Bridge, label, type Plan, plural, briefWhy, isGuess } from "./data";
import { Name } from "./name";
import { mapHref, tableHref } from "./route";

/** All that one database relies on another for: in effect, the contract between two services. */
export function BetweenPanel({ bridge: { from, to, links }, plan, open, setOpen }: { bridge: Bridge; plan: Plan; open: boolean; setOpen: (open: boolean) => void }) {
  const name = (id: string) => {
    const t = plan.table.get(id);
    return t ? label(t) : id;
  };
  return (
    <aside className={`drawer ${open ? "open" : ""}`} aria-label={`What ${from} relies on ${to} for`}>
      <header>
        <div>
          <p className="kind">{plural(links.length, "link")}</p>
          <h1 tabIndex={-1} data-arrive>
            <Name>{from}</Name> relies on <Name>{to}</Name>
          </h1>
        </div>
        <button type="button" className="icon unfold" aria-expanded={open} aria-label="Details" onClick={() => setOpen(!open)}>
          <ChevronUp />
        </button>
        <a className="icon" href={mapHref()} aria-label="Close">
          <X />
        </a>
      </header>
      <div className="body">
        <p className="caution">
          Postgres cannot check these, because a foreign key never reaches into another database. When a row in {to} is deleted, nothing stops it or tells {from}.
        </p>
        {[...Map.groupBy(links, (r) => r.to)].map(([id, same]) => (
          <section key={id} className="target">
            <h2>
              <a className="column" href={tableHref(id)}>
                <Name>{name(id)}</Name>
              </a>{" "}
              <small>used by {plural(new Set(same.map((r) => r.from)).size, "table")}</small>
            </h2>
            <ul>
              {same.map((r) => (
                <li key={`${r.from} ${r.fromColumns.join()}`}>
                  <a href={tableHref(r.from, r.fromColumns[0])}>
                    <Name>{name(r.from)}</Name>
                  </a>
                  <code>{r.fromColumns.join(" + ")}</code>
                  {isGuess(r) && <Answer guesses={[r]} />}
                </li>
              ))}
            </ul>
            {[...new Set(same.map((r) => briefWhy(r)))].map((why) => (
              <p key={why} className="why">
                {why}
              </p>
            ))}
          </section>
        ))}
      </div>
    </aside>
  );
}
