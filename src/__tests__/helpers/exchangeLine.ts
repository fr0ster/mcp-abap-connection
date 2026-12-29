/**
 * The exchange prefix of a log line — `RFC[<connection-id>/<request-id>]` on
 * the RFC wire's lines, `ADT[<connection-id>/<request-id>]` on the
 * connection's — read with plain string code.
 */

/** The `<connection-id>/<request-id>` a line carries, or `undefined`. */
export function idsOf(line: string): string | undefined {
  if (!line.startsWith('RFC[') && !line.startsWith('ADT[')) return undefined;
  const end = line.indexOf(']');
  return end < 0 ? undefined : line.slice(4, end);
}

/**
 * The line without its exchange prefix, for a test whose subject is the rest
 * of the line (the prefix itself is pinned in `exchangeIds.test.ts`).
 */
export function bareLine(line: string): string {
  const ids = idsOf(line);
  return ids === undefined ? line : line.slice(4 + ids.length + 2);
}
