import { escapedControls } from './quietLine.js';

/**
 * What pairs the log lines of one exchange: the connection id and the request
 * id the request carries (`sap-adt-connection-id`, `sap-adt-request-id`, names
 * read without case), as `<connection-id>/<request-id>`, `-` for an id the
 * request does not carry. The connection writes both on every request it
 * sends, so the request, its answer and its failure — on the connection's
 * lines, the `noLog` quiet one included, and on the wire's — say the same
 * pair, and two exchanges never do. A caller's id is its own text: every code
 * point that could break a line is escaped, as on the quiet line.
 */
export function exchangeIds(
  headers: Record<string, string> | undefined,
): string {
  let connection = '';
  let request = '';
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (lower === 'sap-adt-connection-id') connection = String(value);
    else if (lower === 'sap-adt-request-id') request = String(value);
  }
  return `${escapedControls(connection || '-')}/${escapedControls(request || '-')}`;
}
