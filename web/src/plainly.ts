const cast =
  /::(?:(?:"[^"]+"|\w+)\.)?(?:"[^"]+"|\w+)(?: varying| precision)?(?:\(\d+(?:,\d+)?\))?(?: with(?:out)? time zone)?(?:\[\])*/g;

/**
 * An expression without what Postgres adds to it: casts, and the usual schema. The text in quotes is
 * the author's own and stays as it is.
 */
export const plainly = (sql: string) =>
  sql
    .split(/('(?:[^']|'')*')/)
    .map((part, i) => (i % 2 ? part : unschemed(part.replace(cast, "")).replace(/\s+/g, " ")))
    .join("");

export const unschemed = (text: string) => text.replace(/(?<![\w."])public\./g, "");
