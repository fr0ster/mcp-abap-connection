import { escapedControls } from './quietLine.js';

/**
 * Text from outside the package on one log line, readable back unambiguously:
 * a backslash is written `\\`, every code point that can break a line (C0,
 * DEL, C1 with NEL, U+2028, U+2029) `\xNN` or `\uNNNN`, and a lone surrogate
 * `\uNNNN` — which UTF-8 cannot carry, and a log writer would turn into
 * U+FFFD, so two different texts would read the same. A newline and the
 * literal text `\x0a` never read the same. Plain string code.
 */
export function oneLine(text: string): string {
  let out = '';
  for (const char of escapedControls(text.split('\\').join('\\\\'))) {
    const code = char.codePointAt(0) ?? 0;
    out += code >= 0xd800 && code <= 0xdfff ? `\\u${code.toString(16)}` : char;
  }
  return out;
}

/**
 * The start of `text` on one line (`oneLine`), at most `max` characters of
 * what is written: escaped first, then cut, and never inside an escape — a
 * character whose escape does not fit is left out whole.
 */
export function oneLineClipped(text: string, max: number): string {
  let out = '';
  for (const char of text) {
    const piece = oneLine(char);
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

/**
 * A JSON text on one log line and still JSON: `JSON.stringify` leaves DEL,
 * C1 and U+2028/U+2029 as they are, and each is written `\uNNNN` here — the
 * same value, read back by any JSON parser.
 */
export function jsonOneLine(json: string): string {
  let out = '';
  for (const char of json) {
    const code = char.codePointAt(0) ?? 0;
    const breaks =
      (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    out += breaks ? `\\u${code.toString(16).padStart(4, '0')}` : char;
  }
  return out;
}

/**
 * One id in the prefix. Absent is `-`; a value is `oneLine`'s text with `/`,
 * `]` and `,` escaped as `\/`, `\]`, `\,`, and the value `-` itself as `\-` —
 * so absent, empty and `-` differ, and `a/b` + `c` never reads as `a` + `b/c`.
 * A header named more than once gives its values in order, comma-separated.
 */
function idText(values: string[]): string {
  if (values.length === 0) return '-';
  return values
    .map((value) =>
      value === '-'
        ? '\\-'
        : oneLine(value)
            .split('/')
            .join('\\/')
            .split(']')
            .join('\\]')
            .split(',')
            .join('\\,'),
    )
    .join(',');
}

/**
 * What pairs the log lines of one exchange: the connection id and the request
 * id the request is sent with (`sap-adt-connection-id`, `sap-adt-request-id`,
 * names read without case), as `<connection-id>/<request-id>`, each written by
 * `idText`. Given the header fields as they are sent, so the prefix says what
 * SAP receives.
 */
export function exchangeIds(
  fields: Iterable<readonly [string, string]>,
): string {
  const connection: string[] = [];
  const request: string[] = [];
  for (const [name, value] of fields) {
    const lower = name.toLowerCase();
    if (lower === 'sap-adt-connection-id') connection.push(value);
    else if (lower === 'sap-adt-request-id') request.push(value);
  }
  return `${idText(connection)}/${idText(request)}`;
}

/** The connection's prefix for a request sent with `headers`: `ADT[…]`. */
export function connectionTag(
  headers: Record<string, string> | undefined,
): string {
  return `ADT[${exchangeIds(Object.entries(headers ?? {}))}]`;
}

/** `tag text`, or the text alone for a line that belongs to no request. */
export function tagged(tag: string | undefined, text: string): string {
  return tag === undefined ? text : `${tag} ${text}`;
}
