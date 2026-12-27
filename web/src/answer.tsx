import { Check, Copy, X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { canCopy, useCopy } from "./copy";
import type { Relation } from "./data";

/** An answer about a guess, as a line of groundplan.json. Without "right" it takes an earlier one back. */
const answerLine = (r: Relation, right?: boolean) => JSON.stringify({ from: r.from, column: r.fromColumns[0], to: r.to, toColumn: r.toColumns[0], right });

/** Only groundplan open can write the file; a page that was built and hosted cannot. */
const Save = createContext<((guess: Relation, right: boolean) => void) | undefined>(undefined);

type Notice = { guess: Relation; right?: boolean; error?: string };

/** Lets the guesses inside it be answered with one click, and says what was saved until the reader moves on. */
export function Answers({ canSave, reload, children }: { canSave?: boolean; reload: () => Promise<void>; children: React.ReactNode }) {
  const [notice, setNotice] = useState<Notice>();
  const last = useRef(Promise.resolve()); // One at a time, so that quick clicks all count and the newest map is shown.
  const bar = useRef<HTMLDivElement>(null);
  const send = async (guess: Relation, right?: boolean) => {
    try {
      const res = await fetch("answer", { method: "POST", headers: { "Content-Type": "application/json" }, body: answerLine(guess, right) });
      if (!res.ok) throw new Error((await res.text()).trim());
      await reload();
      setNotice(right === undefined ? undefined : { guess, right });
    } catch (err) {
      setNotice({ guess, right, error: err instanceof TypeError ? "groundplan is no longer running." : err instanceof Error ? err.message : String(err) });
    }
  };
  const save = (guess: Relation, right?: boolean) => {
    last.current = last.current.then(() => send(guess, right));
  };
  useEffect(() => {
    // The button that was pressed is gone, and the keyboard would start over at the top of the page.
    if (notice && document.activeElement === document.body) bar.current?.focus({ preventScroll: true });
  }, [notice]);
  useEffect(() => {
    const leave = () => setNotice(undefined);
    addEventListener("hashchange", leave);
    return () => removeEventListener("hashchange", leave);
  }, []);
  return (
    <Save value={canSave ? save : undefined}>
      {children}
      <div className="notice" role="status" ref={bar} tabIndex={-1} hidden={!notice}>
        {notice && (
          <>
            <p>
              {notice.error ? (
                `Not saved: ${notice.error}`
              ) : (
                <>
                  <strong>{notice.guess.fromColumns[0]}</strong> marked {notice.right ? "right" : "wrong"}
                </>
              )}
            </p>
            {!notice.error && (
              <button type="button" onClick={() => save(notice.guess)}>
                Undo
              </button>
            )}
            <button type="button" className="icon" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
              <X />
            </button>
          </>
        )}
      </div>
    </Save>
  );
}

/** For someone who knows the database: say whether a guess is right. */
export function Answer({ guesses }: { guesses: Relation[] }) {
  const save = useContext(Save);
  if (!save && !canCopy) return null;
  // One pair for each link, so that no click answers for a link that was not read.
  return guesses.map((r) => (
    <p key={`${r.from} ${r.fromColumns[0]} ${r.to}`} className="answer">
      <span>{guesses.length === 1 ? "Know this one?" : `${r.from}.${r.fromColumns[0]}`}</span>
      {[true, false].map((right) =>
        save ? (
          <button key={String(right)} type="button" onClick={() => save(r, right)}>
            {right ? <Check aria-hidden="true" /> : <X aria-hidden="true" />}
            {right ? "Right" : "Wrong"}
          </button>
        ) : (
          <CopyAnswer key={String(right)} guess={r} right={right} />
        ),
      )}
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
