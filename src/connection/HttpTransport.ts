/**
 * An ADT request carried over HTTP.
 *
 * The obvious one, and until now the one that did not exist as a thing: RFC was
 * an object while HTTP was a branch inside `getAxiosInstance()`. An axis with a
 * code path on one end cannot be named in a type — a default type parameter has
 * nothing to point at — so this is what makes the two ends symmetrical.
 *
 * Nothing to open or give back at this level. A request takes a socket from
 * the wire's pool (see `sendPooled()`), no socket is the session, and there is
 * no conversation to establish; `open()` only offers the
 * credential its logon, and the subclasses add the session mechanism.
 *
 * **Where the two axes touch.** TLS client-certificate material comes from the
 * CREDENTIAL — a certificate authenticates through the transport rather than
 * through a header. The provider presents it at the logon (`logonTarget()`);
 * the client is built lazily from it on the first request, over the
 * constructor's `agentOptions` (`ca`, `rejectUnauthorized` — settings that are
 * not the credential). Material that changes between logons drops the client;
 * the cookie jar and the CSRF token are the session's and stay.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  type ClientRequest,
  Agent as HttpAgent,
  type AgentOptions as HttpAgentOptions,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from 'node:http';
import { Agent, type AgentOptions, request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';
import { authError } from '@mcp-abap-adt/auth-errors';
import type {
  AuthOutcome,
  ICertificateMaterial,
  ILogonTarget,
} from '@mcp-abap-adt/interfaces-auth';
import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
} from 'axios';
import type { ILogger } from '../logger.js';
import { mergeCookieHeaders } from '../utils/cookies.js';
import { AuthRefusedError, WireLogonError } from './authErrors.js';
import { type IWireBodyLogOptions, loggedBodyChars } from './bodyLimit.js';
import { CSRF_CONFIG, CSRF_ERROR_MESSAGES } from './csrfConfig.js';
import { rawTextAnswer } from './exactText.js';
import { factWords, failureCopy, httpFailure } from './failureFacts.js';
import {
  type IAdtEstablishContext,
  type IAdtSessionContext,
  type IAdtTransport,
  type IAdtTransportRequest,
  type IAdtTransportResponse,
  refusalOf,
} from './IAdtTransport.js';
import {
  isSessionTypeHeader,
  isStatefulRequest,
  SESSION_TYPE_HEADER,
} from './statefulRequest.js';

/**
 * The pool every request of the wire goes through: the options of Node's own
 * global agents (`node -p "http.globalAgent.options"`), which plain `http:`
 * used before the wire had an agent of its own for it — kept-alive sockets,
 * the most recently freed taken first, an idle one closed after 5 s.
 */
const POOLED: HttpAgentOptions = {
  keepAlive: true,
  scheduling: 'lifo',
  timeout: 5000,
};

/**
 * What one dispatch learns from its agent while it runs: the socket its last
 * request went out on, whether that socket had carried a request before, and
 * how many bytes it had read then — so that a byte of an answer is seen
 * however little of it arrived — and whether a redirect was followed (an
 * answer, so never resent).
 */
interface PooledAttempt {
  sent?: { socket: Duplex; reused: boolean; bytesRead: number };
  redirected?: boolean;
}

/**
 * Which dispatch a request belongs to. Node hands a request to its agent
 * (`addRequest()`) inside the `ClientRequest` constructor, so in the async
 * context of the dispatch that made it.
 */
const pooledAttempts = new AsyncLocalStorage<PooledAttempt>();

/**
 * The sockets that have carried a request. A socket is reused when it is in
 * here as a request gets it — whether the agent took it from its free list
 * (`reuseSocket()`) or handed it straight from a finished request to a queued
 * one, which bypasses `reuseSocket()` (a caller's `maxSockets`).
 */
const carried = new WeakSet<Duplex>();

function bytesReadOf(socket: Duplex): number {
  const bytesRead = (socket as { bytesRead?: unknown }).bytesRead;
  return typeof bytesRead === 'number' ? bytesRead : -1;
}

function noteRequest(request: ClientRequest): void {
  const attempt = pooledAttempts.getStore();
  request.once('socket', (socket: Duplex) => {
    const reused = carried.has(socket);
    carried.add(socket);
    if (attempt !== undefined) {
      attempt.sent = { socket, reused, bytesRead: bytesReadOf(socket) };
    }
  });
}

type AddRequest = (
  this: unknown,
  request: ClientRequest,
  options: unknown,
) => void;

/**
 * Sees every request the agent is given. `addRequest()` is Node's own entry
 * of an agent (every `ClientRequest` with an agent calls it); not in the
 * typings, so reached through this one cast.
 */
function seeRequests(agent: HttpAgent): void {
  const target = agent as unknown as { addRequest: AddRequest };
  const add = target.addRequest;
  target.addRequest = function addRequest(request, options) {
    noteRequest(request);
    add.call(this, request, options);
  };
}

class PooledHttpAgent extends HttpAgent {
  constructor(options: HttpAgentOptions) {
    super(options);
    seeRequests(this);
  }
}

class PooledHttpsAgent extends Agent {
  constructor(options: AgentOptions) {
    super(options);
    seeRequests(this);
  }
}

/** The codes of a socket that ended before an answer: "socket hang up" is `ECONNRESET`. */
const UNANSWERED_CODES: ReadonlySet<string> = new Set(['ECONNRESET', 'EPIPE']);

function codeOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  try {
    return (error as { code?: unknown }).code;
  } catch {
    return undefined;
  }
}

/**
 * Whether a failed dispatch is the one case resent: it went out on a socket
 * taken from the pool, no redirect was followed, and the socket ended with no
 * byte of an answer read — the server had closed the idle connection while
 * the request was being written onto it.
 */
function diedOnPooledSocket(error: unknown, attempt: PooledAttempt): boolean {
  const sent = attempt.sent;
  if (sent === undefined || !sent.reused || attempt.redirected === true) {
    return false;
  }
  if (sent.bytesRead < 0 || bytesReadOf(sent.socket) !== sent.bytesRead) {
    return false;
  }
  if (typeof error === 'object' && error !== null && 'response' in error) {
    if ((error as { response?: unknown }).response !== undefined) return false;
  }
  const code = codeOf(error);
  return typeof code === 'string' && UNANSWERED_CODES.has(code);
}

/** A body that can be written a second time: not a stream. */
function resendable(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return true;
  return typeof (data as { pipe?: unknown }).pipe !== 'function';
}

/**
 * Whether a `Set-Cookie`'s attributes delete it: `Max-Age` of zero or less, or
 * an `Expires` already in the past — SAP's own deletions are the latter
 * (`expires=Tue, 01-Jan-1980 00:00:01 GMT`, a one-character value). Read by
 * splitting, not by pattern; `Date.parse` reads the date.
 */
function deletesCookie(attributes: string[]): boolean {
  for (const attribute of attributes) {
    const [rawName, ...rawValue] = attribute.split('=');
    const name = rawName?.trim().toLowerCase();
    const value = rawValue.join('=').trim();
    if (name === 'max-age') {
      const seconds = Number(value);
      if (value !== '' && Number.isFinite(seconds) && seconds <= 0) return true;
    }
    if (name === 'expires') {
      const at = Date.parse(value);
      if (Number.isFinite(at) && at <= Date.now()) return true;
    }
  }
  return false;
}

/** The cookie that names a stateful ABAP context. */
const CONTEXT_COOKIE = 'sap-contextid';

/** How an exchange's answer is folded in: quietly for a `noLog` request's. */
function quietIngest(context: {
  noLog?: true | undefined;
}): { noLog: true } | undefined {
  return context.noLog ? { noLog: true } : undefined;
}

/** The address is the wire's: no base URL of the client's is put before it. */
const ABSOLUTE = { baseURL: '', allowAbsoluteUrls: true } as const;

const NOT_THIS_SYSTEM =
  'The address of the request is not on the system this connection is for; the request was not sent.';

const REDIRECTED_ELSEWHERE =
  'The system answered with a redirect that leaves its own address; the redirect was not followed.';

const REDIRECTED_TO_ANOTHER_CLIENT =
  'The system answered with a redirect that changes the sap-client of the request; the redirect was not followed.';

/**
 * The `sap-client` values a query names, in order: a name compared trimmed and
 * in any case, as ICF reads it, and its list form `sap-client[]` too.
 */
function clientsInQuery(search: URLSearchParams): string[] {
  const named: string[] = [];
  for (const [name, value] of search) {
    const key = name.trim().toLowerCase();
    if (key === 'sap-client' || key === 'sap-client[]') named.push(value);
  }
  return named;
}

/** Whether two hops name the same `sap-client` values, or both none. */
function sameClients(from: URL, next: URL): boolean {
  const before = clientsInQuery(from.searchParams);
  const after = clientsInQuery(next.searchParams);
  return (
    before.length === after.length &&
    before.every((client, index) => client === after[index])
  );
}

/** The port a URL is served on: the one it states, else its scheme's. */
function portOf(url: URL): string {
  return url.port || (url.protocol === 'https:' ? '443' : '80');
}

/**
 * A redirect is followed to the same host name or a subdomain of it, with the
 * port setting unchanged, and never from `https:` down to `http:`.
 *
 * `from` is where the hop starts: the request's own address, then each address
 * followed to. The port setting is unchanged when both leave it to the scheme
 * (80 to 443), or both are served on the same port. A subdomain ends in the whole host name after a dot;
 * no host name ends in an IP address, so an address has none.
 */
function followsTo(from: URL, next: URL): boolean {
  return (
    (next.hostname === from.hostname ||
      next.hostname.endsWith(`.${from.hostname}`)) &&
    (next.port === from.port || portOf(next) === portOf(from)) &&
    (next.protocol === from.protocol ||
      (from.protocol === 'http:' && next.protocol === 'https:'))
  );
}

/** What axios takes off a hop that changes the origin (axios 1.22 and later). */
const CARRIED_ON_A_HOP = ['authorization', 'cookie'];

/**
 * Puts back on a followed hop what the hop before it sent and axios took off.
 *
 * axios 1.22 and later strip `Authorization` and `Cookie` from every hop that
 * changes the origin, before the request's own `beforeRedirect` runs; until
 * then, follow-redirects kept them for the same host name, a subdomain of it
 * and the step up from `http:` to `https:`. A hop this wire follows is one of
 * those (`followsTo()`), and every other hop is refused before anything is
 * sent, so the hop carries the credential and the session the hop before it
 * sent — read from the headers follow-redirects reports that hop dispatched
 * (`requestDetails.headers`), after axios merged the names case-insensitively,
 * never from the request's own header object. A header the hop before did not
 * send is not added: a credential axios sent as the URL's userinfo is not in
 * those headers, and axios restores it on a same-origin hop only. Only where
 * the hop has none of that name.
 */
function carryOnHop(hop: object, previous: Record<string, string>): void {
  const present = new Set(Object.keys(hop).map((name) => name.toLowerCase()));
  for (const [name, value] of Object.entries(previous)) {
    const lower = name.toLowerCase();
    if (!CARRIED_ON_A_HOP.includes(lower) || present.has(lower)) continue;
    Reflect.set(hop, name, value);
    present.add(lower);
  }
}

/** The platform's logoff, which answers `200` while expiring the session cookie. */
const ICF_LOGOFF_PATH = '/sap/public/bc/icf/logoff';

/**
 * A `Cookie` header without `sap-contextid`, for a request that is not stateful.
 *
 * `sap-contextid` names the stateful ABAP context a `LOCK` opened, and SAP
 * routes any request carrying it into that context — header or no header. So
 * a "stateless" request that carried it was not stateless: it ran in the
 * lock's context. Measured on E19 (BASIS 816) and E98 (BASIS 756), 2026-09-27,
 * one connection, a package locked, written and unlocked twice:
 *
 * - E19: the second `PUT` answered 400 PAK/058 "Package … is already locked" —
 *   the first write's save was still in that context's `CL_PACKAGE` buffer;
 * - E98: every `PUT` answered 423 "Resource … is not locked (invalid lock
 *   handle)".
 *
 * Without the cookie on the non-stateful requests, both systems wrote twice
 * and deleted on the same connection. Eclipse ADT does the same thing its
 * own way: its trace shows one stateful session for `LOCK` and `UNLOCK`
 * alone, and every other request — the `PUT` included — in a session of its
 * own.
 *
 * The jar itself keeps the cookie: the stateful requests that follow, the
 * `UNLOCK` above all, still need to reach the context that holds the lock.
 */
function withoutContextCookie(cookie: string | undefined): string | undefined {
  if (!cookie) return cookie;
  const kept = cookie
    .split(/;\s*/)
    .filter((pair) => pair && pair.split('=')[0]?.trim() !== CONTEXT_COOKIE)
    .join('; ');
  return kept || undefined;
}

// The one verdict every wire takes; re-exported for the wires built on this one.
export { isStatefulRequest } from './statefulRequest.js';

/** A 404 there means the system has no such endpoint, not that it is unwell. */
/**
 * A response's headers as fields, or none. They come from outside the type
 * system: whatever is not a plain object of fields is no headers at all.
 */
function headerFields(headers: unknown): Record<string, unknown> | undefined {
  return isFields(headers) ? headers : undefined;
}

function isFields(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The headers of the response a failed request carries, or none. */
function refusalHeaders(error: unknown): Record<string, unknown> | undefined {
  if (typeof error !== 'object' || error === null || !('response' in error)) {
    return undefined;
  }
  const response = error.response;
  if (
    typeof response !== 'object' ||
    response === null ||
    !('headers' in response)
  ) {
    return undefined;
  }
  return headerFields(response.headers);
}

/**
 * The CSRF token a response's headers carry: a non-empty string, else none —
 * an array, a number or an empty value is no token.
 */
function csrfTokenIn(headers: unknown): string | undefined {
  const fields = headerFields(headers);
  if (fields === undefined) return undefined;
  const token = fields['x-csrf-token'];
  return typeof token === 'string' && token !== '' ? token : undefined;
}

function absentEndpoint(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | undefined)
    ?.response?.status;
  return status === 404 || status === 501;
}

/** The cookie the CSRF token is bound to: re-earned with the token, never kept. */
const XSRF_COOKIE_PREFIX = 'sap-XSRF_';

/** Two fingerprints name the same session: the same cookies, the same values. */
function sameSession(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, value] of a) {
    if (b.get(name) !== value) return false;
  }
  return true;
}

/**
 * SAP answered, but not as the session handed over. The answer rides on the
 * error as `response`, as on any refusal; the words are fixed.
 */
function notTheSession(
  response: IAdtTransportResponse,
  what: string,
): Error & { response: IAdtTransportResponse } {
  const error = new Error(
    `The session handed over did not answer as itself: ${what}. Nothing was logged on and nothing is logged off; this connection is spent.`,
  ) as Error & { response: IAdtTransportResponse };
  error.response = response;
  return error;
}

const MATERIAL_FIELDS = ['cert', 'key', 'pfx', 'passphrase'] as const;

/**
 * The material fields a provider offered, and nothing else: a key outside
 * them (`ca`, `rejectUnauthorized`) belongs to `agentOptions`, and a field
 * offered as `undefined` was not offered.
 */
function materialOf(offered: ICertificateMaterial): ICertificateMaterial {
  const taken: ICertificateMaterial = {};
  for (const field of MATERIAL_FIELDS) {
    const value = offered[field];
    if (value !== undefined) Object.assign(taken, { [field]: value });
  }
  return taken;
}

/** Material is the same when every field holds the same value, buffers by bytes. */
function sameMaterial(
  a: ICertificateMaterial | null,
  b: ICertificateMaterial,
): boolean {
  if (!a) return Object.keys(b).length === 0;
  return MATERIAL_FIELDS.every((field) => {
    const left = a[field];
    const right = b[field];
    if (left === right) return true;
    if (left === undefined || right === undefined) return false;
    return Buffer.from(left).equals(Buffer.from(right));
  });
}

/** What an HTTP wire builds its client from: its two pooled agents. */
export interface HttpClientAgents {
  httpAgent: HttpAgent;
  httpsAgent: Agent;
}

/**
 * How an HTTP wire reaches the network: the axios instance every request goes
 * through, built from the wire's agents (built anew when a logon offers other
 * TLS material), and the node request a logoff goes out on — the seam where
 * its write is seen. `nodeHttpClient` is the shipped one; a consumer or a test
 * hands its own to the constructor (`httpClient`).
 */
export interface HttpClientFactory {
  create(agents: HttpClientAgents): AxiosInstance;
  logoffRequest(
    options: RequestOptions,
    onResponse: (response: IncomingMessage) => void,
  ): ClientRequest;
}

/** axios over the wire's agents, and node's own `http` / `https` for a logoff. */
export const nodeHttpClient: HttpClientFactory = {
  create: (agents) => axios.create(agents),
  logoffRequest: (options, onResponse) =>
    options.protocol === 'https:'
      ? httpsRequest(options, onResponse)
      : httpRequest(options, onResponse),
};

/**
 * Whether the server certificate is verified: yes, as Node does, unless told
 * otherwise in so many words.
 *
 * `agentOptions.rejectUnauthorized`, when the caller set it, decides — it is
 * the caller's own code. Otherwise `TLS_REJECT_UNAUTHORIZED=0` or
 * `NODE_TLS_REJECT_UNAUTHORIZED=0` turns verification off, and nothing else
 * does: unset, `1` and a typo (`false`, `no`) all verify, so a misread
 * variable fails closed. A self-signed system is trusted with
 * `agentOptions.ca`, not by turning verification off.
 */
function verifiesServerCertificate(options: AgentOptions): boolean {
  if (typeof options.rejectUnauthorized === 'boolean') {
    return options.rejectUnauthorized;
  }
  return !(
    process.env.TLS_REJECT_UNAUTHORIZED === '0' ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  );
}

export class HttpTransport implements IAdtTransport {
  /**
   * A real wire, usable on its own: it sends, holds a jar, and earns a CSRF
   * token. What the two subclasses add is not the wire but the SESSION
   * MECHANISM — the cloud resource, the platform logoff — which is a different
   * question and the one the consumer answers by taking one of them.
   *
   * A bare one therefore does something well defined: it carries requests and
   * never asks for or gives back a session. Which system a connector is for is
   * enforced by its type parameter, not by this being unusable.
   */
  readonly kind: string = 'http';

  private instance: AxiosInstance | null = null;

  /**
   * The agents that open a socket for one request and keep none — the
   * logoff's, and the resend's after a pooled socket died. Built with the
   * client, from the same options.
   */
  private fresh: { http: HttpAgent; https: Agent } | null = null;

  /**
   * The TLS material the last logon offered. The client is built from it, and
   * a logon offering different material drops the client — never the jar.
   */
  private material: ICertificateMaterial | null = null;

  /** Whether this wire has said that it does not verify the server certificate. */
  private saidUnverified = false;

  /**
   * The wire's own state.
   *
   * Here rather than on the connection because it is what HTTP *is*: a cookie
   * jar, the session those cookies address, and the application server the
   * session lives on. A connection that held these would be holding them for
   * every transport, including one that can never fill them.
   */
  private readonly jar = new Map<string, string>();
  private combined: string | null = null;
  private appServer: string | null = null;
  private token: string | null = null;

  constructor(
    private readonly agentOptions: () => AgentOptions = () => ({}),
    protected readonly logger: ILogger | null = null,
    /**
     * `client`: the SAP client (mandant) every request on this wire
     * addresses, from the first one on: the establishing call is where the
     * session and its CSRF token are issued, so a client applied any later is
     * applied to a session that already lives in another one. See
     * `clientHeaders()`.
     *
     * `baseUrl`: the system this wire addresses, required. A path a caller
     * sends is put on it; every request the wire originates itself — the
     * CSRF fetch, the cloud preflight, the logoff — goes to its origin.
     *
     * `httpClient`: how the wire reaches the network. Absent: `nodeHttpClient`.
     *
     * `logWire`, `maxLoggedBodyChars`: how much of a body a log line about a
     * request on this wire may carry — the connection's preview of a
     * refusal's body (`loggedBodyChars()`). The HTTP wire writes no body lines
     * of its own. As over RFC: none without `logWire`.
     */
    private readonly options: {
      client?: string;
      baseUrl: string;
      httpClient?: HttpClientFactory;
    } & IWireBodyLogOptions,
  ) {}

  /**
   * A body reaches a log line only with `logWire`, and then at most
   * `maxLoggedBodyChars` of it — the connection's refusal preview, the one
   * body a line about an HTTP request carries.
   */
  loggedBodyChars(): number {
    return loggedBodyChars(this.options);
  }

  /**
   * The system's origin: where the wire's own requests go — the CSRF fetch,
   * the session check, the cloud preflight, the logoff — whatever path the
   * configured URL carries. The same base the connection's `getBaseUrl()`
   * answers.
   */
  protected origin(): string {
    return new URL(this.options.baseUrl).origin;
  }

  /** The base URL without a trailing slash, for a caller's path to be put on. */
  protected base(): string {
    return this.options.baseUrl.endsWith('/')
      ? this.options.baseUrl.slice(0, -1)
      : this.options.baseUrl;
  }

  /**
   * Fold a response into the wire state.
   *
   * Says nothing about what the change MEANS — whether a new session id is an
   * establishment or a replacement is a question about the session's lifetime,
   * which this has no way to answer and no business answering.
   */
  ingest(
    headers?: Record<string, unknown>,
    options?: { noLog?: true | undefined },
  ): void {
    if (!headers) return;
    this.rememberAppServer(headers, options?.noLog === true);

    const setCookie = headers['set-cookie'] as string[] | string | undefined;
    // Nothing was set, so nothing is folded in — not even the client, which is
    // an assertion ON the cookies a response brought rather than a cookie of
    // its own. Asserting it here would give a wire that has never been issued
    // anything a `Cookie` header to send, and the code above reads a non-empty
    // jar as "this connection holds something".
    if (!setCookie) return;
    for (const entry of Array.isArray(setCookie) ? setCookie : [setCookie]) {
      if (typeof entry !== 'string') continue;
      const [nameValue, ...attributes] = entry.split(';');
      if (!nameValue) continue;
      const [name, ...rest] = nameValue.split('=');
      const trimmed = name?.trim();
      if (!trimmed) continue;
      // A deletion removes the cookie, and is told by its expiry, not its
      // value: SAP's logoff deletes every cookie with a one-character value
      // and `expires=Tue, 01-Jan-1980 00:00:01 GMT` (on-premise, 2026-10-13). Kept,
      // a deleted `SAP_SESSIONID` would read as a session the server has
      // just ended.
      if (deletesCookie(attributes)) {
        this.jar.delete(trimmed);
        continue;
      }
      this.jar.set(trimmed, rest.join('=').trim());
    }

    // SAP answers `sap-usercontext` with the system default rather than the
    // client that was asked for; folded in as it came, later requests would
    // route to a client the caller never named — on a read-only one, every
    // write comes back 403.
    if (this.options.client) {
      this.jar.set('sap-usercontext', `sap-client=${this.options.client}`);
    }

    // Recomputed from what the jar holds now, deletions included.
    const combined = Array.from(this.jar.entries())
      .map(([name, value]) => (value ? `${name}=${value}` : name))
      .join('; ');
    this.combined = combined || null;
  }

  /** What to put on the `Cookie` header, or nothing if the jar is empty. */
  cookies(): string | null {
    return this.combined;
  }

  /**
   * The session's cookies, for the caller to keep and hand back to
   * `resume()`: the jar without `sap-XSRF_*`, which belongs to the CSRF token
   * and is earned again with it. `SAP_SESSIONID_*`, `sap-usercontext`,
   * `sap-contextid` — so a stateful request after the resume reaches the same
   * ABAP context — and whatever else the server set to keep the session where
   * it lives. `null` while the wire holds no live `SAP_SESSIONID`.
   */
  sessionCookies(): string | null {
    if (!this.holdsSessionCookie()) return null;
    const pairs = Array.from(this.jar.entries())
      .filter(([name]) => !name.startsWith(XSRF_COOKIE_PREFIX))
      .map(([name, value]) => (value ? `${name}=${value}` : name));
    return pairs.join('; ');
  }

  /**
   * Take over the session `session` names: see `IAdtTransport.resume`.
   *
   * The request is the CSRF fetch on the discovery endpoint — the fallback on
   * a `404` there, as `establish()` does, in the same session — with no
   * credential and no retry. On the cloud wire it says
   * `x-sap-security-session: use`, because the seeded jar holds a session
   * (`sessionHeaders`).
   */
  async resume(context: IAdtSessionContext, session: string): Promise<void> {
    this.forgetSession();
    this.ingest({
      'set-cookie': session
        .split(';')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ''),
    });
    const handed = this.sessionFingerprint();
    if (handed.size === 0) {
      this.forgetSession();
      throw new Error(
        'The session handed over names no SAP_SESSIONID, so there is no session to take over; nothing was sent.',
      );
    }

    const base = this.origin();
    const endpoints = [
      `${base}${CSRF_CONFIG.ENDPOINT}`,
      `${base}${CSRF_CONFIG.FALLBACK_ENDPOINT}`,
    ];
    let response: IAdtTransportResponse | undefined;
    for (const [index, url] of endpoints.entries()) {
      try {
        // No `context.authorize`: the session's cookies are the only thing
        // that may authenticate this request. And no redirect followed: a
        // redirect is not the session answering — followed, a login page's
        // 200, or a SAP_SESSIONID replaced on the way, would be judged
        // instead of what SAP said. Not admitted, a 3xx rejects as it came.
        const fixed = this.fix({
          method: 'GET',
          url,
          headers: {
            ...context.extraHeaders,
            ...CSRF_CONFIG.REQUIRED_HEADERS,
          },
        });
        response = await this.dispatch(fixed, this.dress(fixed), undefined, {
          maxRedirects: 0,
        });
        break;
      } catch (error) {
        if (index === 0 && absentEndpoint(error)) continue;
        // SAP's answer as it is — a 401 for a session that is gone.
        throw error;
      }
    }
    if (!response) throw new Error(CSRF_ERROR_MESSAGES.NOT_IN_HEADERS);

    context.observe(response.headers);
    this.ingest(response.headers as Record<string, unknown>);
    if (!sameSession(handed, this.sessionFingerprint())) {
      throw notTheSession(
        response,
        'the answer names another session, or none',
      );
    }
    const token = (response.headers as Record<string, unknown>)['x-csrf-token'];
    if (typeof token !== 'string' || token === '') {
      throw notTheSession(response, 'the answer carries no CSRF token');
    }
    this.token = token;
    // The credential's logon, now that the session has answered: what it
    // brings — TLS material — is for the requests that follow.
    await context.logon(this.logonTarget());
  }

  /**
   * Which ABAP session this wire is on.
   *
   * `SAP_SESSIONID` and nothing else: `sap-usercontext` is ours and does not
   * name a session, and a fingerprint that moved when it did would report a
   * replacement every time the client was re-asserted.
   */
  sessionFingerprint(): Map<string, string> {
    const fingerprint = new Map<string, string>();
    for (const [name, value] of this.jar) {
      // Non-empty only: an empty value names no session.
      if (name.startsWith('SAP_SESSIONID') && value !== '') {
        fingerprint.set(name, value);
      }
    }
    return fingerprint;
  }

  /**
   * The cookies a logoff carries: the jar without `sap-contextid`.
   *
   * The logoff ends the HTTP security session `SAP_SESSIONID` names, and with
   * it every ABAP context of that session. Measured on an on-premise system with bare HTTP
   * (2026-10-13): a LOCK held in a stateful context, then a logoff carrying
   * `SAP_SESSIONID_ABC_001` and `sap-usercontext` but no `sap-contextid` →
   * 200, `SAP_SESSIONID` deleted, and an independent session then got the
   * LOCK: the context ended and the lock was released. A logoff that carried a
   * stale (deleted) `sap-contextid` got 400 and closed nothing. So the
   * context cookie never rides on a logoff.
   */
  protected logoffCookies(): string | null {
    const pairs = Array.from(this.jar.entries())
      .filter(([name]) => name !== CONTEXT_COOKIE)
      .map(([name, value]) => (value ? `${name}=${value}` : name));
    return pairs.length > 0 ? pairs.join('; ') : null;
  }

  /**
   * Whether this wire holds a non-empty `SAP_SESSIONID_*` cookie it received —
   * the one condition under which a logoff is sent.
   *
   * Read from the jar, never from `sessionEstablished()`, which a wire may
   * answer otherwise (BASIS 7.40 says yes with no such cookie). The evidence,
   * on an on-premise system (ABAP code and measurement): `CL_HTTP_SERVER_NET->send_response`
   * sets `SAP_SESSIONID_<SID>_<CLIENT>` only when that request created a
   * security session (`m_security_session_created`), whatever the status — a
   * 404 or 403 after logon carried it and the session was alive; and the ICF
   * logoff ends a session only when that cookie is present. So a logoff
   * without it ends nothing, and one with it is owed whatever the status that
   * brought it.
   */
  protected holdsSessionCookie(): boolean {
    return this.sessionFingerprint().size > 0;
  }

  /**
   * A session exists when the server named one.
   *
   * `SAP_SESSIONID` is what a lock is bound to, so its absence means there is
   * nothing to hold one — the connection can read and can keep nothing.
   */
  sessionEstablished(): boolean {
    return this.sessionFingerprint().size > 0;
  }

  /**
   * Headers that keep this connection on the server its session lives on.
   *
   * `sap-adt-saplb: fetch` asks the server to name itself — it answers on every
   * request, so the binding survives a restart that moves us. `saplb` is that
   * name sent back. `REDISPATCH_ON_SHUTDOWN` is what Eclipse asks for: if the
   * server is going down, send us elsewhere rather than fail.
   */
  affinityHeaders(): Record<string, string> {
    return {
      'sap-adt-saplb': 'fetch',
      ...(this.appServer
        ? { saplb: this.appServer, 'saplb-options': 'REDISPATCH_ON_SHUTDOWN' }
        : {}),
    };
  }

  /**
   * The client, said the way ABAP hears it: the `sap-client` header.
   *
   * ICF takes the client from the `sap-client` header or query parameter, or
   * from the `sap-usercontext` cookie — and NOT from `X-SAP-Client`, which it
   * ignores. Measured against an on-prem system (client 100 the default),
   * plain curl with basic auth on `/sap/bc/adt/core/discovery`:
   * `X-SAP-Client: 999` answers 200 from client 100, `sap-client: 999` answers
   * 401. Before this, the client reached the system only through the cookie,
   * which the wire holds from the first response on — so the first request,
   * the one that opens the session and earns the CSRF token, always landed in
   * the default client, and a wrong client failed one request late.
   *
   * The header rather than the query parameter: it addresses the client
   * without rewriting a URL the caller built, and it rides on the detached
   * goodbye the same way it rides on everything else.
   */
  protected clientHeaders(): Record<string, string> {
    return this.options.client ? { 'sap-client': this.options.client } : {};
  }

  /**
   * The `sap-usercontext` cookie the client is asserted with, from the first
   * request on — before any response could have set one.
   *
   * Added when a request is dressed rather than put in the jar: the jar is
   * what the server issued, and a jar that held something before the first
   * answer would read as a connection that holds a session.
   */
  private clientCookie(): string | undefined {
    return this.options.client
      ? `sap-usercontext=sap-client=${this.options.client}`
      : undefined;
  }

  /**
   * What this wire says about the session it is already in, on every request.
   *
   * Empty here, because it is not the same on every wire: a cloud session is a
   * resource that has to be named, an on-prem one arrives with the logon, and
   * an RFC conversation has no such notion at all. A wire that has something to
   * say overrides this.
   */
  protected sessionHeaders(): Record<string, string> {
    return {};
  }

  /**
   * Earn a CSRF token, and with it the cookies that name the session.
   *
   * The token and the session are one thing on this wire: SAP binds a lock
   * handle to the `SAP_SESSIONID` the same exchange sets, so a token kept
   * across a new session would be presented against a session it was never
   * issued for.
   */
  async establish(context: IAdtEstablishContext): Promise<void> {
    // Idempotent. Asked again before a mutation, a wire that already holds a
    // token must not spend a round trip earning another — SAP binds the lock
    // handle to the session the token came with, so a second exchange would
    // move the session out from under a lock taken against the first.
    if (this.token) return;

    const base = this.origin();
    const endpoints = [
      `${base}${CSRF_CONFIG.ENDPOINT}`,
      // BASIS < 7.52 has no /sap/bc/adt/core/discovery.
      `${base}${CSRF_CONFIG.FALLBACK_ENDPOINT}`,
    ];
    let last: Error | undefined;
    for (const [index, url] of endpoints.entries()) {
      // One request per endpoint, and no delay: a failed request is its own
      // error, and asked again a host that refused the connection or answered
      // 500 says nothing new. The second endpoint is not a retry — it exists
      // for a system that HAS no `/sap/bc/adt/core/discovery` (BASIS < 7.52),
      // which the server says by answering 404 there. Asked after a refused
      // connection or a network error, it would ask a host that is not
      // answering to answer a different path.
      // `noResend`: the fetch is one request, the fallback a second — the
      // first answer, whatever it is, is the request's.
      if (index > 0 && (context.noResend || !absentEndpoint(last))) break;
      try {
        // Authorized per request: a provider may renew behind the call.
        const auth: Record<string, string> = {};
        await context.authorize(auth);
        const response = await this.send({
          method: 'GET',
          url,
          headers: {
            ...auth,
            ...context.extraHeaders,
            ...CSRF_CONFIG.REQUIRED_HEADERS,
          },
          // The flags of the request the token is fetched for: under
          // `noResend` the fetch, too, goes once and follows no redirect.
          ...(context.noResend ? { noResend: true } : {}),
          ...(context.noLog ? { noLog: true } : {}),
          // `rawText`: under `noResend` this answer may be the request's.
          ...(context.rawText ? { rawText: true } : {}),
        });

        // Handed up BEFORE the token is read: the cookies are the session,
        // and a fold that only happened on success would lose the session a
        // tokenless answer still opened. And before the fold: an answer the
        // connection refuses as a gone session's throws here, and nothing
        // of it reaches the jar.
        //
        // `noResend`: a status the client resolved outside `2xx` is SAP's
        // refusal, and goes on as one — its status and body, the shape any
        // refusal has — to the handling below, which observes it once.
        if (
          context.noResend &&
          (response.status < 200 || response.status >= 300)
        ) {
          throw httpFailure({ response });
        }
        context.observe(response.headers);
        this.ingest(headerFields(response.headers), quietIngest(context));

        const token = csrfTokenIn(response.headers);
        if (token !== undefined) {
          this.token = token;
          this.logger?.debug('CSRF token obtained');
          return;
        }
        // A 200 without a token is not an absent endpoint: the fallback is
        // not asked, and this is the error.
        last = new Error(CSRF_ERROR_MESSAGES.NOT_IN_HEADERS);
      } catch (error) {
        // The provider's refusal to authorize leaves as it is: it is its
        // word. So does a session verdict — the connection's own, thrown by
        // `authorize` or `observe`: it carries no response, so nothing below
        // folds anything of it in or reads it as an absent endpoint.
        if (error instanceof AuthRefusedError) throw error;

        // The wire's own failure (`httpFailure`) or the connection's verdict
        // as it is; anything else said by its facts, never its text.
        last = error instanceof Error ? error : failureCopy(error);
        const headers = refusalHeaders(error);
        if (headers !== undefined) {
          // A refusal can still carry the cookies that matter — handed up
          // first, so one the connection refuses is not folded in.
          context.observe(headers);
          this.ingest(headers, quietIngest(context));
        }

        // A refused logon, named as one — after its cookies are in. What to
        // do about it is not the wire's to decide.
        if (refusalOf(error)?.status === 401) {
          throw new WireLogonError(error, 401);
        }

        // …and the token itself. SAP answers 405 to a GET on some endpoints
        // and puts the token in the header anyway, and other refusals carry
        // one too.
        //
        // `noResend`: only a `2xx` fetch yields a token; a refusal is the
        // request's answer.
        const onError = context.noResend ? undefined : csrfTokenIn(headers);
        if (onError !== undefined) {
          this.token = onError;
          if (!context.noLog) {
            this.logger?.debug('CSRF token arrived on a refusal, and is kept');
          }
          return;
        }
      }
    }
    // The original error, with its `response`, when there was one: the
    // classification above this reads `error.response.status`, and a generic
    // replacement would tell it nothing.
    throw last ?? new Error(CSRF_ERROR_MESSAGES.NOT_IN_HEADERS);
  }

  /** The token this wire earned, or nothing if it has not earned one. */
  csrfToken(): string | null {
    return this.token;
  }

  adoptCsrfToken(token: string | null): void {
    this.token = token;
  }

  /** Drop everything the wire was holding. The socket outlives none of it. */
  forgetSession(): void {
    this.jar.clear();
    this.combined = null;
    this.appServer = null;
    // The token was issued INTO the session being dropped. Kept, it would be
    // presented against a session it was never bound to.
    this.token = null;
  }

  /**
   * Take the application server's name from a response, if it named one. Only
   * ever from the server's own answer — never guessed.
   */
  private rememberAppServer(
    headers: Record<string, unknown>,
    /** A `noLog` request's answer: the server is kept, its name not logged. */
    quiet: boolean,
  ): void {
    const key = Object.keys(headers).find(
      (k) => k.toLowerCase() === 'sap-adt-saplb',
    );
    const value = key ? headers[key] : undefined;
    if (typeof value === 'string' && value && value !== this.appServer) {
      this.appServer = value;
      if (!quiet) {
        this.logger?.debug(`Session is on application server ${value}`);
      }
    }
  }

  /**
   * Everything this wire adds to a request of its own accord: the cookies it
   * holds, and the headers that keep it on the server its session lives on.
   *
   * Here rather than on the connection because they are HTTP's — a cookie jar
   * and a dispatcher to stay bound to — and a connection that threaded them
   * would be threading them for every wire, including one that has neither.
   *
   * MERGED with whatever the caller set: a SAML session IS the credential's
   * cookie, and replacing it would send the request out unauthenticated while
   * looking like it carried a session.
   */
  private dress(request: IAdtTransportRequest): Record<string, string> {
    this.refuseAnotherClient(request);
    const headers = request.headers;
    const stateful = isStatefulRequest(request);
    const dressed: Record<string, string> = {
      ...this.affinityHeaders(),
      ...this.sessionHeaders(),
      ...(stateful ? this.sessionTypeHeaders() : {}),
      ...headers,
    };
    // `stateless`: the caller's own session header goes, in whatever letter
    // case it was written; the context cookie is filtered below, as for every
    // request that is not stateful.
    if (request.stateless) {
      for (const name of Object.keys(dressed)) {
        if (isSessionTypeHeader(name)) delete dressed[name];
      }
    }
    // The caller's spelling of the client goes; the wire's goes in last. It is
    // the same value — refuseAnotherClient saw to that — said once.
    for (const name of Object.keys(dressed)) {
      if (name.trim().toLowerCase() === 'sap-client') delete dressed[name];
    }
    Object.assign(dressed, this.clientHeaders());
    // Whatever the caller spelled the header as: HTTP does not tell `Cookie`
    // from `cookie`, and a lowercase one spread in above would bypass the
    // filter below.
    let callerCookie: string | undefined;
    for (const name of Object.keys(dressed)) {
      if (name.trim().toLowerCase() !== 'cookie') continue;
      callerCookie = mergeCookieHeaders(callerCookie, dressed[name]);
      delete dressed[name];
    }
    // The client cookie last, so it wins: on the first request it is the only
    // thing that names the client, and later the jar already holds the same
    // value.
    const merged = mergeCookieHeaders(
      mergeCookieHeaders(callerCookie, this.combined ?? undefined),
      this.clientCookie(),
    );
    // Filtered on the merged header, not only on the jar: a caller's own
    // `Cookie` can carry the context too — the connection's CSRF and 401
    // retries put the whole jar there — and a non-stateful request must not
    // reach the context whichever way the cookie arrived.
    const cookie = stateful ? merged : withoutContextCookie(merged);
    if (cookie) dressed.Cookie = cookie;
    else delete dressed.Cookie;
    return dressed;
  }

  /**
   * How this wire asks for the stateful session: `x-sap-adt-sessiontype:
   * stateful`, as Eclipse sends on its `LOCK` and `UNLOCK` over HTTP. A wire
   * whose system is hurt by the header overrides this (BASIS 7.40, see
   * `LegacyOnPremHttpTransport`).
   */
  protected sessionTypeHeaders(): Record<string, string> {
    return { [SESSION_TYPE_HEADER]: 'stateful' };
  }

  /**
   * The client belongs to the connection. Another client is another logon —
   * its own user and password, its own session and CSRF token — so a caller
   * that names one in a `sap-client` header, query string or `params` entry, in
   * any case, or in a `sap-usercontext` cookie, is refused before anything is sent: sending it would land the request in
   * that client with the session and credential of this one. Naming the
   * connection's own client is harmless and passes.
   */
  private refuseAnotherClient(request: IAdtTransportRequest): void {
    const own = this.options.client || undefined;
    const named: string[] = [];
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (name.trim().toLowerCase() === 'sap-client') named.push(String(value));
    }
    // The query as axios will send it — the URL's own and the structured
    // `params`, serialised by axios itself (which trims and encodes names), so
    // what is checked is what goes out. A name is compared trimmed and in any
    // case, as ICF reads it.
    // The request is fixed by now (`fix`): its URL already holds the `params`,
    // serialised once by axios.
    const sent = axios.getUri({
      url: request.url ?? '',
      ...(request.params !== undefined ? { params: request.params } : {}),
    });
    // Then read the way Node's adapter addresses it: through a WHATWG URL,
    // which drops tabs and line breaks anywhere in it — `sap-cl\nient` goes
    // out as `sap-client`. A URL that does not parse is not sent either.
    let search: URLSearchParams;
    try {
      search = new URL(sent, 'http://client.check.invalid').searchParams;
    } catch {
      search = new URLSearchParams();
    }
    // A list goes out as `sap-client[]=…`; refused all the same.
    named.push(...clientsInQuery(search));
    // And the cookie ICF also reads: `sap-usercontext=sap-client=<n>` in a
    // caller's `Cookie`. The connection's own CSRF and 401 retries put the
    // whole jar there, so a wire given no client admits the client its jar
    // holds — the one the system answered with — and nothing else.
    const cookieOwn = own ?? this.jarClient();
    const cookieNamed: string[] = [];
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (name.trim().toLowerCase() !== 'cookie') continue;
      for (const pair of String(value).split(';')) {
        const [cookieName, ...rest] = pair.split('=');
        if (cookieName?.trim().toLowerCase() !== 'sap-usercontext') continue;
        for (const [key, client] of new URLSearchParams(
          rest.join('=').trim(),
        )) {
          if (key.trim().toLowerCase() === 'sap-client')
            cookieNamed.push(client);
        }
      }
    }
    for (const client of cookieNamed) {
      if (client === cookieOwn) continue;
      throw new Error(
        `the request names client ${client}, but the connection is ${
          own ? `for client ${own}` : 'given no client'
        }: the client belongs to the connection — another client is another connection, with its own credential`,
      );
    }
    for (const client of named) {
      if (client === own) continue;
      throw new Error(
        `the request names client ${client}, but the connection is ${
          own ? `for client ${own}` : 'given no client'
        }: the client belongs to the connection — another client is another connection, with its own credential`,
      );
    }
  }

  /** The client the jar's `sap-usercontext` names, as the system set it. */
  private jarClient(): string | undefined {
    const context = this.jar.get('sap-usercontext');
    if (context === undefined) return undefined;
    for (const [key, client] of new URLSearchParams(context)) {
      if (key.toLowerCase() === 'sap-client') return client;
    }
    return undefined;
  }

  /**
   * A path is put on the base URL; an absolute address is left as it is
   * written. Which ones a request may go to is `admitAddress()`'s.
   */
  private address(url: string): string {
    if (!url.startsWith('/')) return url;
    return `${this.base()}${url}`;
  }

  /**
   * Whether an address is on the system this wire is for: the scheme, host and
   * port of the `baseUrl` it was built with. Read by the URL parser the client
   * itself uses, so what is compared is where the request would go; an address
   * that does not parse is on no system.
   */
  private onThisSystem(url: string): boolean {
    try {
      const own = new URL(this.options.baseUrl);
      const named = new URL(this.address(url));
      return named.protocol === own.protocol && named.host === own.host;
    } catch {
      return false;
    }
  }

  /**
   * A request goes only to the system the connection is for: a path, or that
   * system's own origin written out. An address on another origin is refused.
   *
   * The one address elsewhere this wire sends to is not a request's: the
   * logoff resource the cloud session document links to, which the wire read
   * from the system's own answer and sends only its logoff to
   * (`sendDetached()`).
   */
  admitAddress(url: string): void {
    if (!this.onThisSystem(url)) throw new Error(NOT_THIS_SYSTEM);
  }

  /**
   * What this wire says to a provider at a logon.
   *
   * TLS material is taken: the client is built from it, over `agentOptions`,
   * and material that differs by value from the last logon's drops the client
   * so the next request builds a new agent. Logon parameters belong to the RFC
   * wire; a provider that needs them is told so and decides what that means.
   */
  protected logonTarget(): ILogonTarget {
    return {
      tlsMaterial: (offered): AuthOutcome => {
        const material = materialOf(offered);
        if (!sameMaterial(this.material, material)) {
          this.instance = null;
        }
        this.material = material;
        return { ok: true };
      },
      logonParameters: (): AuthOutcome => ({
        ok: false,
        refusal: authError['logon-target']({
          wire: 'http',
          refused: 'logon-parameters',
        }),
      }),
    };
  }

  private client(): AxiosInstance {
    if (!this.instance) {
      const options = this.agentOptions();
      const rejectUnauthorized = verifiesServerCertificate(options);

      if (!rejectUnauthorized && !this.saidUnverified) {
        this.saidUnverified = true;
        this.logger?.debug(
          'TLS: the server certificate is not verified (explicit opt-out)',
        );
      }

      // Both schemes pool their sockets, `https:` as plain `http:` always
      // has: a TLS handshake per request is what keep-alive saves. The
      // caller's `agentOptions` and the TLS material win over the pool's
      // options — `keepAlive: false` there turns the pool off for `https:`.
      const tls = { ...options, rejectUnauthorized, ...this.material };
      this.instance = (this.options.httpClient ?? nodeHttpClient).create({
        httpAgent: new PooledHttpAgent(POOLED),
        httpsAgent: new PooledHttpsAgent({ ...POOLED, ...tls }),
      });
      this.fresh = {
        http: new HttpAgent({ keepAlive: false }),
        https: new Agent({ ...tls, keepAlive: false }),
      };
    }
    return this.instance;
  }

  /**
   * The logon, and nothing else to ask for: an HTTP session arrives with the
   * establishing call.
   *
   * The credential is offered the logon here, before any request — a cloud
   * preflight included. "There is no session resource here" is a fact about
   * this wire, and a fact is stated, not left for a caller to discover.
   */
  async open(context: IAdtSessionContext): Promise<void> {
    await context.logon(this.logonTarget());
  }

  /**
   * Nothing to give back at this level.
   *
   * The two concrete wires override it — the cloud one sends the logoff its
   * session document links to, the on-prem one the platform logoff. A bare HTTP wire has
   * neither, and says so by doing nothing.
   */
  async close(
    _context: IAdtSessionContext,
    _written?: () => void,
  ): Promise<void> {}

  /**
   * The platform's own logoff, `/sap/public/bc/icf/logoff`: the session's
   * cookies (taken by the caller before its first await, without
   * `sap-contextid`), no session headers, its write reported through
   * `written`. On-prem it is the only goodbye; on cloud it is the goodbye when
   * the server linked no logoff resource of its own — it ends a cloud security
   * session too (measured on a BTP trial with bare HTTP, 2026-10-13: the same
   * cookies were refused with 401 right after it, accepted before).
   */
  protected async sendIcfLogoff(
    context: IAdtSessionContext,
    snapshot: { cookies: string; affinity: Record<string, string> },
    written?: () => void,
  ): Promise<void> {
    await this.sendLogoff(
      context,
      `${this.origin()}${ICF_LOGOFF_PATH}`,
      { ...snapshot, session: {} },
      written,
    );
  }

  /**
   * The logoff, sent as Eclipse ADT 3.60.3 sends it when a project is closed.
   *
   * The session's cookie and nothing that logs on: the service answers
   * `sap-authenticated: not required`, so a credential would only be handed to
   * a public endpoint that ignores it (measured on a BTP trial, 2026-10-12).
   * What is snapshotted — the cookie, the affinity, the session headers — is
   * taken by the caller before its first await, because the teardown clears it
   * while the close is suspended.
   *
   * Its answer is not read: it is the same `200` and the same goodbye page for
   * a live session, one already ended and no cookie at all, so it says nothing
   * about THIS session; and when the logoff cannot end one, the reason is an
   * error message whose status the ICF kernel picks, which no ABAP source shows.
   */
  protected async sendLogoff(
    context: IAdtSessionContext,
    url: string,
    snapshot: {
      cookies: string;
      affinity: Record<string, string>;
      session: Record<string, string>;
    },
    /** Called once the logoff's bytes are on the socket; see `close()`. */
    written?: () => void,
  ): Promise<void> {
    // Nothing that logs on, whoever put it in the context: the goodbye carries
    // the session's cookie and no credential.
    const extra = Object.fromEntries(
      Object.entries(context.extraHeaders ?? {}).filter(
        ([name]) => name.trim().toLowerCase() !== 'authorization',
      ),
    );
    try {
      await this.sendDetached(
        {
          method: 'GET',
          // A redirect is an answer like any other: the logoff has arrived,
          // and its answer is not read. Not followed — that would send the
          // session's cookie on to wherever the server points — and not
          // reported as a failure to say goodbye.
          validateStatus: (status: number) => status >= 200 && status < 400,
          url,
          headers: {
            ...snapshot.affinity,
            // Detached, so not dressed: the client is said here in so many
            // words, as on every other request of this wire.
            ...this.clientHeaders(),
            ...extra,
            ...snapshot.session,
            Accept: '*/*',
            'sap-adt-request-id': randomUUID().replace(/-/g, ''),
            'sap-cancel-on-close': 'true',
            Cookie: snapshot.cookies,
          },
        },
        written,
      );
      // `noLog`: a logoff a `noLog` request's answer caused writes no line.
      if (!context.noLog) {
        this.logger?.debug('Told the server the session is finished');
      }
    } catch (error) {
      if (!context.noLog) {
        this.logger?.debug(
          `Could not tell the server the session is finished: ${factWords(error)}`,
        );
      }
    }
  }

  /**
   * Throws for a status the request does not admit — axios rejects, and the
   * wire hands up `httpFailure`'s copy: SAP's answer as `response` and
   * `status`, the code, fixed words — never axios's error, which holds the
   * request's config.
   */
  async send(request: IAdtTransportRequest): Promise<IAdtTransportResponse> {
    const fixed = this.fix(request);
    return this.dispatch(fixed, this.dress(fixed));
  }

  /**
   * The request read once, into plain values: what the client guard checks is
   * then exactly what goes out. The headers are copied, and the URL and
   * `params` are serialised here, once, by axios — the dispatch sends that URL
   * and no `params`, so nothing the caller handed over is read a second time
   * (a getter that answers differently on its second read changes nothing).
   *
   * The address is checked here, before the request is dressed, and what was
   * checked — parsed and absolute — is what is sent. Every request but the
   * logoff passes through.
   */
  private fix(request: IAdtTransportRequest): IAdtTransportRequest {
    const { headers, params, url, ...rest } = request;
    this.admitAddress(url);
    const fixed: IAdtTransportRequest = {
      ...rest,
      url: axios.getUri({
        ...ABSOLUTE,
        url: new URL(this.address(url)).href,
        ...(params !== undefined ? { params } : {}),
      }),
    };
    if (headers !== undefined) {
      const copied: Record<string, string> = {};
      for (const [name, value] of Object.entries(headers)) {
        copied[name] = value;
      }
      fixed.headers = copied;
    }
    return fixed;
  }

  /**
   * Send EXACTLY these headers, with nothing of the wire's live state mixed in.
   *
   * For a goodbye, and only for a goodbye. `disconnect()` releases the
   * transition queue before the logoff is even written, so the request is
   * still being assembled while the connection is already free to `connect()`
   * again — and by the time it goes
   * out, the jar can hold a different session. Dressing it then merges the LIVE
   * `SAP_SESSIONID` over the snapshot, and `mergeCookieHeaders` lets the later
   * value win on a repeated name, so the goodbye for the old session arrives
   * addressed to the new one and closes it.
   *
   * Reading the cookies synchronously is necessary and was not sufficient: the
   * snapshot survived only until the send path put the jar back on top of it.
   */
  protected async sendDetached(
    request: IAdtTransportRequest,
    /** Called once the request's bytes are on the socket. */
    written?: () => void,
  ): Promise<IAdtTransportResponse> {
    // No redirect followed, whether or not the write is watched.
    return this.dispatch(request, { ...request.headers }, written, {
      maxRedirects: 0,
    });
  }

  /**
   * The node request a logoff goes out on — the seam where its write is seen:
   * the `httpClient`'s, node's own `http` / `https` by default, as axios would
   * use with redirects off. The logoff's answer is not read, so not following a
   * redirect changes nothing.
   */
  protected logoffRequest(
    options: RequestOptions,
    onResponse: (response: IncomingMessage) => void,
  ): ClientRequest {
    return (this.options.httpClient ?? nodeHttpClient).logoffRequest(
      options,
      onResponse,
    );
  }

  /** The agent a logoff goes out on: never a pooled one. */
  private goodbyeAgent(options: RequestOptions): RequestOptions['agent'] {
    const agent = options.agent;
    if (agent instanceof PooledHttpsAgent) return this.fresh?.https ?? false;
    if (agent instanceof PooledHttpAgent) return this.fresh?.http ?? false;
    return agent === undefined || agent === null ? false : agent;
  }

  /**
   * One request, sent once more — on a new connection — in exactly one case,
   * a named exception to "no retries": it went out on a socket taken from the
   * pool, and that socket ended with no byte of an answer (`ECONNRESET` —
   * "socket hang up" — or `EPIPE`). A server closes an idle kept-alive
   * connection when it likes, and a request written onto it as it closes is
   * lost unread; left alone, a cleanup `UNLOCK` dies so and the enqueue lock
   * stays with the session until SM12 (mcp-abap-adt#314). The session is the
   * cookies', not the socket's (measured on an on-premise system, 2026-10-23:
   * an `UNLOCK` on a new connection with the same cookies and handle released
   * the lock), so the resend carries the same config — the same cookies,
   * session headers, CSRF token and body.
   *
   * Never resent: a request on a socket opened for it, one that read any byte
   * of an answer, one after a redirect, one with a stream body, and the resend
   * itself — it goes on a fresh agent, so its failure is the caller's error.
   * The risk, stated: a server that read the request and died before a byte of
   * its answer would run it twice.
   */
  private async sendPooled(
    config: AxiosRequestConfig,
    /** The request's `noResend`: sent once, its failure the caller's. */
    once: boolean,
    /** The request's `noLog`: the wire writes no line about it. */
    quiet: boolean,
  ): Promise<AxiosResponse> {
    const attempt: PooledAttempt = {};
    try {
      return await pooledAttempts.run(attempt, () =>
        this.client()({
          ...config,
          beforeRedirect: (...hop) => {
            attempt.redirected = true;
            config.beforeRedirect?.(...hop);
          },
        }),
      );
    } catch (error) {
      const fresh = this.fresh;
      if (
        once ||
        fresh === null ||
        !resendable(config.data) ||
        !diedOnPooledSocket(error, attempt)
      ) {
        throw error;
      }
      // `noLog`: the request's one line is the connection's quiet one.
      if (!quiet) {
        this.logger?.debug(
          'HTTP: a pooled connection closed before any answer; the request is sent once more on a new connection',
        );
      }
      return this.client()({
        ...config,
        httpAgent: fresh.http,
        httpsAgent: fresh.https,
      });
    }
  }

  private async dispatch(
    request: IAdtTransportRequest,
    headers: Record<string, string>,
    written?: () => void,
    /** `maxRedirects: 0` for the adoption probe and the logoff. */
    redirects?: { maxRedirects: number },
  ): Promise<IAdtTransportResponse> {
    let elsewhere: Error | undefined;
    let at: URL | undefined;
    const config: AxiosRequestConfig = {
      ...ABSOLUTE,
      // Asked on every hop of a redirect: see `followsTo()`.
      beforeRedirect: (hop, _response, previous) => {
        const href: unknown = hop.href;
        if (typeof href === 'string') {
          const next = new URL(href);
          // The request's address as it went out, its `params` included.
          const requested = new URL(
            axios.getUri({
              ...ABSOLUTE,
              url: this.address(request.url),
              ...(request.params !== undefined
                ? { params: request.params }
                : {}),
            }),
          );
          // A hop that names another client than the request — changed,
          // added or removed — would land in another logon: not followed.
          if (!sameClients(requested, next)) {
            elsewhere = new Error(REDIRECTED_TO_ANOTHER_CLIENT);
            throw elsewhere;
          }
          if (followsTo(at ?? requested, next)) {
            at = next;
            const hopHeaders: unknown = hop.headers;
            if (typeof hopHeaders === 'object' && hopHeaders !== null) {
              // What the hop before sent, as follow-redirects reports it.
              carryOnHop(hopHeaders, previous.headers);
            }
            return;
          }
        }
        elsewhere = new Error(REDIRECTED_ELSEWHERE);
        throw elsewhere;
      },
      ...(redirects ?? {}),
      // `noResend`: following a redirect would send the request again.
      ...(request.noResend ? { maxRedirects: 0 } : {}),
      // The write is the point `disconnect()` resolves at: the request's
      // `finish`, emitted once its bytes are handed to the socket — not when
      // the server answers, which it may do minutes later or never.
      ...(written !== undefined
        ? {
            transport: {
              request: (
                options: RequestOptions,
                onResponse: (response: IncomingMessage) => void,
              ) => {
                // A socket of its own: a pooled keep-alive socket's write can
                // succeed after the server closed it, losing the logoff after
                // `finish`. The wire's fresh agents open a new connection and
                // keep none (node sends `Connection: close` on it) — over
                // `https:` with the pool's TLS options. A proxy's agent is
                // kept; with no agent at all, `agent: false` does the same.
                const outgoing = this.logoffRequest(
                  { ...options, agent: this.goodbyeAgent(options) },
                  onResponse,
                );
                outgoing.once('finish', written);
                return outgoing;
              },
            },
          }
        : {}),
      method: request.method,
      // The connection hands over a PATH; putting a server in front of it is
      // this wire's job. RFC's is to write the same path into the request line
      // as it stands — handed an absolute URL there, SADT_REST_RFC_ENDPOINT
      // dumps with STRING_OFFSET_TOO_LARGE. Neither can be done for both from
      // above, which is why addressing sits here.
      url: this.address(request.url),
      headers,
      ...(request.data !== undefined ? { data: request.data } : {}),
      ...(request.params !== undefined ? { params: request.params } : {}),
      ...(request.timeout !== undefined ? { timeout: request.timeout } : {}),
      ...(request.validateStatus !== undefined
        ? { validateStatus: request.validateStatus }
        : {}),
      // `rawText`: the body as bytes, which axios's default transform leaves
      // alone; what the connection reads and what the caller gets are both
      // made of them (`rawTextAnswer`).
      ...(request.rawText ? { responseType: 'arraybuffer' } : {}),
    };
    // A logoff opens a socket of its own and is never resent: its answer is
    // not read, and its write is what `disconnect()` resolves at.
    let response: AxiosResponse;
    try {
      response =
        written !== undefined
          ? await this.client()(config)
          : await this.sendPooled(
              config,
              request.noResend === true,
              request.noLog === true,
            );
    } catch (error) {
      if (elsewhere !== undefined) throw elsewhere;
      // Never as the client threw it: axios's error holds this request's
      // config — its credential headers among it — and words naming the host.
      // SAP's answer and the code go up; nothing else of it does.
      throw httpFailure(error, request.rawText === true);
    }

    const answer: IAdtTransportResponse = {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: response.data,
    };
    return request.rawText ? rawTextAnswer(answer) : answer;
  }
}
