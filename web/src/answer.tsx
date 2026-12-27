import { Check, X } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { canCopy, useCopy } from "./copy";
import { type Relation, sameLink, type Tried } from "./data";

/** An answer about a guess, as a line of groundplan.json. Without "right" it takes an earlier one back. */
const answerLine = (r: Relation, right?: boolean) => JSON.stringify({ from: r.from, column: r.fromColumns[0], to: r.to, toColumn: r.toColumns[0], right });

const Say = createContext<(guess: Relation, right: boolean) => void>(() => {});

type Notice = { guess: Relation; right?: boolean; error?: string };

interface Props {
  canSave?: boolean; // groundplan open can write the file. On a page that was built and hosted an answer lasts until it is closed.
  reload: () => Promise<void>;
  setTried: (next: (was: Tried[]) => Tried[]) => void;
  children: ReactNode;
}

/** Lets the guesses inside it be answered with one click, and says what became of the last answer until the reader moves on. */
export function Answers({ canSave, reload, setTried, children }: Props) {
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
  const say = (guess: Relation, right?: boolean) => {
    if (!canSave) {
      setTried((was) => [...was.filter((t) => !sameLink(t.guess, guess)), ...(right === undefined ? [] : [{ guess, right }])]);
      setNotice(right === undefined ? undefined : { guess, right });
      return;
    }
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
    <Say value={say}>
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
                  {!canSave && <small>Not saved, this is a hosted copy.</small>}
                </>
              )}
            </p>
            {!notice.error && (
              <button type="button" onClick={() => say(notice.guess)}>
                Undo
              </button>
            )}
            {!canSave && canCopy && <CopyLine key={answerLine(notice.guess, notice.right)} guess={notice.guess} right={notice.right} />}
            <button type="button" className="icon" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
              <X />
            </button>
          </>
        )}
      </div>
    </Say>
  );
}

/** For someone who knows the database: say whether a guess is right. */
export function Answer({ guesses }: { guesses: Relation[] }) {
  const say = useContext(Say);
  // One pair for each link, so that no click answers for a link that was not read.
  return guesses.map((r) => (
    <p key={`${r.from} ${r.fromColumns[0]} ${r.to}`} className="answer">
      <span>{guesses.length === 1 ? "Know this one?" : `${r.from}.${r.fromColumns[0]}`}</span>
      <button type="button" onClick={() => say(r, true)}>
        <Check aria-hidden="true" />
        Right
      </button>
      <button type="button" onClick={() => say(r, false)}>
        <X aria-hidden="true" />
        Wrong
      </button>
    </p>
  ));
}

function CopyLine({ guess, right }: { guess: Relation; right?: boolean }) {
  const [done, copy] = useCopy();
  return (
    <button type="button" title="The line to add to groundplan.json" onClick={() => copy(answerLine(guess, right))}>
      {done ? "Copied" : "Copy line"}
    </button>
  );
}
