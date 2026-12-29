/**
 * What carries an ADT request to the server.
 *
 * The credential says how a request proves who it is; this says what the
 * request travels over. They are independent axes, and on-prem is where both
 * are real choices: the same ADT REST call goes over HTTP, or over RFC to
 * `SADT_REST_RFC_ENDPOINT` — the FM Eclipse ADT itself uses through JCo — on a
 * system where stateful HTTP sessions are not usable. ABAP Cloud has one
 * transport, so its connector takes no such parameter.
 *
 * **Said by the caller, never sniffed.** Which transport is in use is a fact
 * about the deployment, not something to be discovered by trying one and
 * watching it fail — the same rule `SessionStrategy` states for session
 * mechanics.
 */

import type { ILogonTarget } from '@mcp-abap-adt/interfaces-auth';

/** One request, in the terms every transport can honour. */
export interface IAdtTransportRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  data?: unknown;
  /**
   * Query parameters, unserialised.
   *
   * Part of the request rather than folded into `url` by the caller, because
   * the two transports carry them differently: HTTP hands them to a client
   * that serialises them, RFC has no such step and must write them into the
   * URI itself. A transport that ignored them would send the request without
   * its query — silently, and only on one of the two wires.
   */
  params?: Record<string, unknown>;
  /**
   * Milliseconds: the caller's own deadline, and the only one a request
   * carries. Absent means none — no wire sets one of its own, because a
   * client deadline closes the socket and SAP then ends the request running
   * on it, a write in it lost.
   */
  timeout?: number;
  /**
   * Which statuses resolve rather than throw. Absent means the default: 2xx
   * resolves, everything else throws — which the retry and 401 handling above
   * this seam is written against.
   */
  validateStatus?: (status: number) => boolean;
  /**
   * Whether the request runs in the stateful session — the one a lock is
   * taken and released in.
   *
   * A flag rather than a header, because how a session is asked for is the
   * wire's own business. Over HTTP it is `x-sap-adt-sessiontype: stateful`
   * plus the `sap-contextid` cookie that addresses the context; over RFC it is
   * neither — Eclipse's JCo trace carries no session header at all. A request
   * that is not stateful must not reach that context: see
   * `HttpTransport.dress`.
   */
  stateful?: boolean;
  /**
   * The caller's `stateless: true`: the request goes stateless whatever the
   * session mode and whatever session header it carries. Wins in
   * `isStatefulRequest`; the wire strips a conflicting `x-sap-adt-sessiontype`
   * header, in any letter case, and the `sap-contextid` cookie from it.
   */
  stateless?: true | undefined;
  /**
   * The caller's `noResend: true`: the wire sends the request once — no resend
   * on a dead pooled socket — and follows no redirect.
   */
  noResend?: true | undefined;
  /**
   * The caller's `noLog: true`: a line the wire writes about the request
   * carries the method, the path without its query, the integer status and
   * the byte count, and nothing else.
   */
  noLog?: true | undefined;
  /**
   * The caller's `rawText: true`: the body the caller receives as the final
   * answer is the exact text SAP sent; everything inside the connection reads
   * what it reads without the flag (`exactText.ts`).
   */
  rawText?: true | undefined;
}

/** What came back, in the terms every transport can produce. */
export interface IAdtTransportResponse {
  status: number;
  statusText?: string;
  /**
   * Deliberately `unknown`: a transport names its own header container, and a
   * caller narrows what it needs. HTTP has axios's, RFC builds one out of
   * `HEADER_FIELDS`.
   */
  headers: unknown;
  data: unknown;
}

/** What a transport needs from above to establish itself. */
/**
 * What a wire needs from the connection to ask for a session, or give one back.
 *
 * The same shape the establishing call takes, minus the retry knobs: opening a
 * session is one request, and one that is retried is one the caller cannot
 * reason about — a second session may already be open by the time the first
 * answer arrives.
 *
 * No address: a wire that addresses a server (HTTP) was handed its base URL
 * at construction, and one that does not (RFC) has none to be handed.
 */
export interface IAdtSessionContext {
  /**
   * Fill the credential into a request the wire itself originates — the CSRF
   * fetch, the cloud preflight. Not the logoff: it carries the session's cookie
   * and no credential, as Eclipse sends it. Asked per request, never held: a
   * provider may renew behind the call. Throws `AuthRefusedError` when the
   * credential will not authorize it; the request is then not sent.
   */
  authorize(headers: Record<string, string>): Promise<void>;
  /**
   * Called by the wire at each of its logons, before any request: the
   * credential says what it brings — TLS material, logon parameters — and the
   * target says whether the wire took it. Throws `AuthRefusedError` when the
   * credential refuses the logon.
   */
  logon(target: ILogonTarget): Promise<void>;
  /** Anything the conversation carries — the ADT connection id, today. */
  extraHeaders?: Record<string, string>;
  /**
   * The flags of the request this exchange is made for — its CSRF token
   * fetch, say: `noResend` sends the exchange once and follows no redirect,
   * `noLog` keeps what it sees out of the wire's lines.
   */
  noResend?: true | undefined;
  noLog?: true | undefined;
  /** The request's `rawText`: under `noResend` the exchange's answer may be its answer. */
  rawText?: true | undefined;
  /** Where to hand each answer, so the connection sees what the wire saw. */
  observe: (headers: unknown) => void;
}

export interface IAdtEstablishContext extends IAdtSessionContext {
  /**
   * Where to hand each answer. The wire folds a response into its own state;
   * whether a new session id is an establishment or a replacement is a question
   * about the session's lifetime, which is decided above.
   *
   * Handed up BEFORE the wire folds the answer in. It may throw a session
   * verdict — the answer belongs to a session that is gone — and the wire then
   * folds nothing of it and ends the exchange: the verdict carries no
   * response, so it is neither folded in nor read as an absent endpoint.
   *
   * The exchange is one request, never repeated and never delayed; the second
   * endpoint is asked only after the first answered that it does not exist.
   */
  observe: (headers: unknown) => void;
}

export interface IAdtTransport {
  /** For logs, so which transport ran is never inferred from behaviour. */
  readonly kind: string;

  /**
   * Get a session, in whatever way this wire has one.
   *
   * An RFC conversation is opened, and IS the session. ABAP Cloud publishes a
   * session as a resource and this asks for one. On-prem HTTP has neither — its
   * session arrives as a cookie on the establishing call — so its
   * implementation is empty.
   *
   * **Required, not optional.** A wire with nothing to open writes an empty
   * method, which is true of it; the alternative was the connection asking
   * `open?.()` at every teardown — a runtime question about a collaborator it
   * was handed, which is the thing a contract exists to answer instead.
   *
   * This used to be a `SessionStrategy` the connection selected and drove: a
   * second wire abstraction beside this one, in the class every wire shares,
   * describing a mechanism only some of them have.
   */
  open(context: IAdtSessionContext): Promise<void>;

  /**
   * Give the session back.
   *
   * Never throws, and a repeat call finds nothing owed — this is reached from
   * `disconnect()`, which promises to settle. What it does is the wire's: a
   * the logoff the cloud session document links to, the platform's logoff, or
   * closing the conversation.
   *
   * **Two points, told apart.** `written` is called once the goodbye has left
   * — its bytes handed to the socket, not answered — and the returned promise
   * settles when the close is over, answer included. `disconnect()` resolves
   * at the first: SAP queues a logoff behind a request still running in the
   * same stateful ABAP session and answers it only after, yet the ENQUEUE
   * locks go once it arrives (measured on an on-premise system, 2026-10-12 and 2026-10-13), so
   * a caller about to
   * exit needs it sent, not answered. A wire that sends nothing, or whose
   * close is over at once (RFC: when the close call has returned), need not
   * call it: a settled close is past the write.
   */
  close(context: IAdtSessionContext, written?: () => void): Promise<void>;

  /**
   * Throws, in fixed words, for an address this wire does not send a request
   * to: one that is not on the system it is for.
   *
   * Asked by the connection before anything is done for the request — no
   * credential is asked, no token fetched, no header written. The wire checks
   * again in `send()`, on the address it is about to use. Optional: a wire
   * without it is asked nothing here, and answers for its addresses in
   * `send()`.
   */
  admitAddress?(url: string): void;

  /**
   * How many characters of a body a log line about a request on this wire may
   * carry: the connection's preview of a refusal's body is cut to it, `0`
   * writing none. Optional: a wire without it keeps the connection's own
   * preview of at most 200 characters.
   */
  loggedBodyChars?(): number;

  /**
   * Issue one request.
   *
   * Throws for a status `validateStatus` does not admit, carrying `response`
   * on the error — that is the shape the request path classifies against, and
   * a transport that resolved instead would turn a 401 into a success with a
   * logon page in the body.
   *
   * A wire that loses the session it carries — `RfcTransport` when an RFC
   * error ends the stateful conversation — throws `WireSessionLostError`, and
   * decides nothing else: the connection reports the session lost and the
   * instance is spent. It opens no other session in its place. The HTTP wires
   * never throw it: SAP says so in an answer there.
   */
  send(request: IAdtTransportRequest): Promise<IAdtTransportResponse>;

  /**
   * Fold a response into whatever state this wire keeps.
   *
   * Every transport answers, because every transport has an answer — HTTP
   * keeps a cookie jar and the application server it was told about, RFC keeps
   * nothing because its conversation carries the session itself. What the
   * change MEANS is not asked here: whether a new session id is an
   * establishment or a replacement is a question about the session's lifetime,
   * and it is answered above.
   */
  ingest(
    headers?: Record<string, unknown>,
    /** The answer is a `noLog` request's: nothing of it reaches a line. */
    options?: { noLog?: true | undefined },
  ): void;

  /** What to put on the `Cookie` header, or `null` for a wire that has none. */
  cookies(): string | null;

  /**
   * Take over a session that already exists, instead of logging on.
   *
   * `session` is what `sessionCookies()` handed out for it. The wire seeds its
   * jar with those cookies and makes ONE request in that session **without
   * the credential**, earning its CSRF token: a dead session must not quietly
   * become a new one, and a credential on the request would open one (a dead
   * cookie with a good password gets a new `SAP_SESSIONID`, measured). The
   * credential's logon (`context.logon`) is offered only once the session has
   * answered, so what it brings rides on the requests that follow, never on
   * this one.
   *
   * Resolves when SAP answered as that session — a CSRF token, and the
   * `SAP_SESSIONID` it was handed, unchanged. Rejects otherwise with SAP's
   * answer as it is: a `401`, or an error carrying the `response` that did not
   * belong to the session. Nothing is logged off either way: the wire opened
   * nothing.
   *
   * A wire whose session is not something a cookie names — RFC, where it is a
   * conversation — rejects without sending anything.
   */
  resume(context: IAdtSessionContext, session: string): Promise<void>;

  /**
   * The cookies of the session this wire is on, as `resume()` takes them, or
   * `null` while it is on none (or on a wire whose session no cookie names).
   * For the caller to keep; never logged.
   */
  sessionCookies(): string | null;

  /**
   * Which session this wire is on, as something comparable.
   *
   * Empty means "this wire is on no session" — which for HTTP is a system that
   * issued no `SAP_SESSIONID`, and for RFC never happens while the
   * conversation is open, because the conversation IS the session.
   */
  sessionFingerprint(): Map<string, string>;

  /**
   * Does this wire hold a session it can work over?
   *
   * A verdict, not a fact for somebody else to interpret. The connection used
   * to read a fingerprint and a `skipSessionType` flag and decide for every
   * wire at once — which meant carrying, in the class they all share, a
   * property of one deployment: BASIS 7.40, where the stateful header makes the
   * server store locks in session memory instead of the enqueue table.
   *
   * Each wire answers for itself. HTTP has a session when the server named one.
   * An RFC conversation IS the session. A wire whose system names no session is
   * not a broken HTTP one — it is answering truthfully about itself.
   */
  sessionEstablished(): boolean;

  /** Headers that keep this connection on the server its session lives on. */
  affinityHeaders(): Record<string, string>;

  /**
   * Get this wire ready to carry a mutation.
   *
   * HTTP earns a CSRF token, and the cookies that name the session arrive with
   * it. RFC has nothing to earn: the conversation was opened before this and IS
   * the session, and `SADT_REST_RFC_ENDPOINT` returns neither a token nor a
   * cookie however it is asked — so a shared implementation could only be one
   * that fails on one of the two wires, which is what it did.
   *
   * The context is what the wire cannot know: which server, which credential,
   * and where to hand the answer so the session lifetime above can fence and
   * classify it.
   */
  establish(context: IAdtEstablishContext): Promise<void>;

  /** The CSRF token this wire holds, or `null` for a wire that has none. */
  csrfToken(): string | null;

  /**
   * Take a token earned elsewhere.
   *
   * A SAML credential does the exchange itself — the session cookie it earns is
   * the point of it — and the token still has to reach the wire that will
   * present it. `null` drops one without dropping the session around it.
   */
  adoptCsrfToken(token: string | null): void;

  /** Drop the session state this wire was holding. */
  forgetSession(): void;
}

/**
 * The response a refusal carries, whichever client threw it.
 *
 * `IAdtTransport` promises exactly this about a failure and nothing more: the
 * error has a `response`. `HttpTransport` throws a plain `Error` with SAP's
 * answer as the field (`httpFailure`: never axios's error, which holds the
 * request's config); `RfcTransport` throws a plain `Error` with the field too,
 * which is what the contract asks for.
 *
 * Read structurally, because `instanceof AxiosError` is a question about which
 * HTTP client is installed — an answer no other wire can give, and the reason
 * observing a failing response, and noticing a dead session in one, were
 * reachable over one wire only.
 */
/**
 * Which system a wire is for.
 *
 * A marker rather than a class, because a consumer writes their own transports
 * — that is the whole reason the wire is an argument. Constraining a connector
 * to the shipped classes would have made "bring your own wire" impossible while
 * appearing to allow it, since these classes carry private state and so compare
 * nominally.
 *
 * It is still the CALLER who says which system: declaring `system` is that
 * statement, made once by whoever writes the transport rather than at every
 * construction. Nothing reads it at runtime and nothing infers from it — its
 * only job is to stop "ABAP Cloud over RFC" from compiling.
 */
export interface IOnPremTransport extends IAdtTransport {
  readonly system: 'onprem';
}

export interface ICloudTransport extends IAdtTransport {
  readonly system: 'cloud';
}

export function refusalOf(error: unknown): IAdtTransportResponse | null {
  const response = (error as { response?: unknown } | null | undefined)
    ?.response;
  if (!response || typeof response !== 'object') return null;
  const candidate = response as { status?: unknown };
  return typeof candidate.status === 'number'
    ? (response as IAdtTransportResponse)
    : null;
}
