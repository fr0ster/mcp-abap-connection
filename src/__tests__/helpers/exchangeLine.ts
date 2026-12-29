/**
 * The exchange prefix of a log line — `RFC[<connection-id>/<request-id>]` on
 * the RFC wire's lines, `ADT[<connection-id>/<request-id>]` on the
 * connection's — read with plain string code, by the rule the package writes
 * it with (`src/connection/exchangeIds.ts`): a backslash escapes the next
 * character, `\xNN` / `\uNNNN` a code point (a lone surrogate too); an unescaped `]` ends the
 * prefix, `/` splits the two ids, `,` the values of a header named twice; an
 * id that is `-` alone is absent.
 */

interface Prefix {
  /** The ids' text between the brackets, as written. */
  raw: string;
  /** Where the text after the prefix and its space starts. */
  rest: number;
}

function prefixOf(line: string): Prefix | undefined {
  if (!line.startsWith('RFC[') && !line.startsWith('ADT[')) return undefined;
  for (let at = 4; at < line.length; at++) {
    if (line[at] === '\\') {
      at++;
      continue;
    }
    if (line[at] === ']') return { raw: line.slice(4, at), rest: at + 2 };
  }
  return undefined;
}

/** The `<connection-id>/<request-id>` text a line carries, as written. */
export function idsOf(line: string): string | undefined {
  return prefixOf(line)?.raw;
}

/** The line without its exchange prefix, for a test whose subject is the rest. */
export function bareLine(line: string): string {
  const prefix = prefixOf(line);
  return prefix === undefined ? line : line.slice(prefix.rest);
}

/** `text` split at every unescaped `separator`, the escapes kept. */
function splitUnescaped(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let at = 0; at < text.length; at++) {
    const char = text[at] ?? '';
    if (char === '\\') {
      current += char + (text[at + 1] ?? '');
      at++;
    } else if (char === separator) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

function unescaped(text: string): string {
  let out = '';
  for (let at = 0; at < text.length; at++) {
    const char = text[at] ?? '';
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = text[at + 1] ?? '';
    if (next === 'x' || next === 'u') {
      const width = next === 'x' ? 2 : 4;
      out += String.fromCodePoint(
        Number.parseInt(text.slice(at + 2, at + 2 + width), 16),
      );
      at += 1 + width;
    } else {
      out += next;
      at++;
    }
  }
  return out;
}

/** One id's values decoded; `null` when the request did not carry it. */
function decodedId(text: string): string[] | null {
  if (text === '-') return null;
  return splitUnescaped(text, ',').map(unescaped);
}

/** The ids a line carries, decoded; `undefined` for a line with no prefix. */
export function decodedIds(
  line: string,
): { connection: string[] | null; request: string[] | null } | undefined {
  const raw = idsOf(line);
  if (raw === undefined) return undefined;
  const [connection = '', request = ''] = splitUnescaped(raw, '/');
  return { connection: decodedId(connection), request: decodedId(request) };
}
