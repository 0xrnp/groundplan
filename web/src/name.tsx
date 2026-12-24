import { Fragment } from "react";

/** A database name that wraps after an underscore instead of in the middle of a word. */
export function Name({ children }: { children: string }) {
  return children.split(/(?<=[_.])/).map((part, i) => (
    // biome-ignore lint: the parts of one name never move.
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
