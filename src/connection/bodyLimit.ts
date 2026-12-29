/**
 * How much of a body a log line carries before it is cut. An ADT payload is
 * an ABAP source or a repository listing: whole ones are megabytes, and a log
 * sink handed a single line that size is a problem of its own.
 */
export const DEFAULT_MAX_LOGGED_BODY_CHARS = 2000;

/** What a wire is told about the bodies a log line may carry. */
export interface IWireBodyLogOptions {
  /**
   * Whether a log line may carry any of a body. Off by default, and
   * deliberately not inferred from the presence of a logger: `ILogger` has no
   * level predicate, so `logger?.debug()` cannot tell an enabled debug channel
   * from a discarded one.
   */
  logWire?: boolean;

  /**
   * Ceiling on a logged body, in characters. Defaults to 2000. `0` logs the
   * size and none of the bytes, `Infinity` asks for the whole body, and a
   * negative or `NaN` value falls back to the default rather than throwing —
   * a debug option is not worth failing a connection over.
   */
  maxLoggedBodyChars?: number;
}

/** `maxLoggedBodyChars`, a nonsense value read as the default. */
export function bodyCeiling(asked: number | undefined): number {
  const ceiling = asked ?? DEFAULT_MAX_LOGGED_BODY_CHARS;
  // A nonsense ceiling is a typo in a debug option, and a debug option is
  // not worth failing a connection over — but it is worth not honouring. A
  // negative one reaches `slice(0, -n)`, which drops the END of the body
  // while the line still says the rest was merely clipped: a log that lies
  // about what it cut is worse than one that cut too much. `NaN` compares
  // false against every bound, so the test is for the good case.
  return ceiling >= 0 ? Math.floor(ceiling) : DEFAULT_MAX_LOGGED_BODY_CHARS;
}

/**
 * How many characters of a body a log line on a wire with these options may
 * carry: none without `logWire`, else the ceiling.
 */
export function loggedBodyChars(options: IWireBodyLogOptions): number {
  return options.logWire ? bodyCeiling(options.maxLoggedBodyChars) : 0;
}
