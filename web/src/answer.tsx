import { Check, Copy } from "lucide-react";
import { canCopy, useCopy } from "./copy";
import type { Relation } from "./data";

/** The line that records an answer about a guess in groundplan.json. */
const answerLine = (r: Relation, right: boolean) => JSON.stringify({ from: r.from, column: r.fromColumns[0], to: r.to, toColumn: r.toColumns[0], right });

/** For someone who knows the database: copy their answer, to paste into the team's file. */
export function Answer({ guesses }: { guesses: Relation[] }) {
  if (!canCopy) return null;
  // One pair for each link, so that no click answers for a link that was not read.
  return guesses.map((r) => (
    <p key={`${r.from} ${r.fromColumns[0]} ${r.to}`} className="answer">
      <span>{guesses.length === 1 ? "Know this one?" : `${r.from}.${r.fromColumns[0]}`}</span>
      <CopyAnswer guess={r} right />
      <CopyAnswer guess={r} right={false} />
    </p>
  ));
}

function CopyAnswer({ guess, right }: { guess: Relation; right: boolean }) {
  const [done, copy] = useCopy();
  return (
    <button type="button" onClick={() => copy(answerLine(guess, right))}>
      {done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {done ? "Copied for groundplan.json" : right ? "Copy “right”" : "Copy “wrong”"}
    </button>
  );
}
