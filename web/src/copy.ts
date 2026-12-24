import { useEffect, useState } from "react";

/** Browsers only offer the clipboard on https and localhost. Elsewhere text can be selected by hand. */
export const canCopy = Boolean(navigator.clipboard);

/** Copies text, and says so for a moment. */
export function useCopy(): [done: boolean, copy: (text: string) => void] {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return [done, (text) => navigator.clipboard?.writeText(text).then(() => setDone(true), () => setDone(false))];
}
