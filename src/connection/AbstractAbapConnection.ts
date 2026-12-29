import { randomUUID } from 'node:crypto';
import type {
  IAdtWireResponse,
  ICriticalSection,
  IRequestProfiling,
  ISessionLifecycleAware,
} from '@mcp-abap-adt/interfaces-adt-connection';
import { ADT_SESSION_ERROR } from '@mcp-abap-adt/interfaces-adt-connection';
import type {
  IAuthRejection,
  ILogonTarget,
} from '@mcp-abap-adt/interfaces-auth';
import type { SapConfig } from '../config/sapConfig.js';
import type { ILogger } from '../logger.js';
import {
  type RequestLease,
  SessionLifecycle,
  sessionError,
} from '../session/SessionLifecycle.js';
import { isNetworkError } from '../utils/networkErrors.js';
import type { AbapConnection, AbapRequestOptions } from './AbapConnection.js';
import {
  AuthRefusedError,
  type GuardedAnswer,
  NO_CREDENTIAL_TO_RENEW,
  outwardLogonError,
  refusedAgain,
  WireLogonError,
  WireSessionLostError,
} from './authErrors.js';
import { CSRF_ERROR_MESSAGES } from './csrfConfig.js';
import * as csrfRetry from './csrfRetry.js';
import { carryExact, toCallerView } from './exactText.js';
import {
  connectionTag,
  oneLine,
  oneLineClipped,
  tagged,
} from './exchangeIds.js';
import { asArrived, factWords, failureCopy } from './failureFacts.js';
import {
  type IAdtSessionContext,
  type IAdtTransport,
  type IAdtTransportRequest,
  refusalOf,
} from './IAdtTransport.js';
import { quietLine } from './quietLine.js';
import { isStatefulRequest } from './statefulRequest.js';

/**
 * Declares the capabilities explicitly rather than satisfying them by accident.
 * `AbapConnection` is the base contract every transport honours; these two are
 * the HTTP session's own, and naming them means a signature that drifts from
 * the published contract fails to compile here instead of at the consumer.
 *
 * **This gives the consumer instruments; it does not decide for it.** `connect()`
 * opens one session and `disconnect()` closes it. How many connections to hold,
 * how long to hold them and when to let go stays with the caller — there are no
 * thresholds here, no pooling and no eviction, because none of that is knowable
 * from inside a single connection. A session this one did not open is not its
 * business: the session limit is per user and the pool is shared, so a SAP GUI
 * logon of the same user sits in the same list.
 *
 * **Nothing the server decides is treated as something to count on.** Whether it
 * issues a session cookie, whether it still holds a session it issued, how many
 * it will tolerate, how fast it answers a logoff — all of that is its own and
 * may differ by system and release. So each is observed and reported, never
 * relied upon: the logoff is best effort under a bound the caller sets, a
 * missing session cookie is a warning rather than a rule, and no code here
 * counts sessions or predicts the next answer from the last one.
 */
/**
 * Whether a header is already set, whatever case the caller spelled it in.
 *
 * HTTP header names are case-insensitive and these arrive from two directions —
 * this file writes `X-sap-adt-profiling`, a caller may write
 * `x-sap-adt-profiling` — so a plain key lookup would answer "absent" for a
 * header that is present and write it twice.
 */
function hasHeader(headers: Record<string, string>, name: string): boolean {
  const wanted = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === wanted);
}

/**
 * The request's own headers a credential may not replace, lowercased: the
 * wire's session token and the request's content negotiation.
 */
const OUTRANK_THE_CREDENTIAL = ['x-csrf-token', 'content-type', 'accept'];

/**
 * What observing an answer decided: `'kept'` — the session is as it was, or the
 * answer's effects are fenced; `'lost'` — the answer showed the session
 * replaced, the session is lost, and the answer is the caller's.
 */
type SessionObservation = 'kept' | 'lost';

/**
 * The start of a refusal's body, for a log line's fields, on one line: at
 * most `limit` (and 200) characters of what is logged — escaped first, then
 * cut, never inside an escape (`oneLineClipped`); none for a limit of `0`. The body is
 * the wire's, from outside the type system: an absent one, or one that will
 * not serialise (circular, a throwing `toJSON`), is no preview — never a throw
 * that would stand in for the refusal and skip what the answer means.
 */
function dataPreview(data: unknown, limit: number): string | undefined {
  const chars = Math.min(200, limit);
  if (!(chars > 0)) return undefined;
  if (typeof data === 'string') return oneLineClipped(data, chars);
  try {
    const json = JSON.stringify(data);
    return json === undefined ? undefined : oneLineClipped(json, chars);
  } catch {
    return undefined;
  }
}

/** The flags of a request that reach the exchanges made for it. */
type RequestFlags = Pick<
  IAdtTransportRequest,
  'noResend' | 'noLog' | 'rawText'
>;

/**
 * A request's flags, and the prefix of its log lines, for an exchange the
 * connection makes on the request's behalf (a CSRF fetch): the exchange's own
 * lines about the request — its session lost — carry the request's prefix.
 */
type ExchangeFlags = RequestFlags & { tag?: string | undefined };

/** A request's `noResend`, `noLog` and `rawText`, and nothing else of it. */
function flagsOf(request: RequestFlags): RequestFlags {
  return {
    ...(request.noResend ? { noResend: true } : {}),
    ...(request.noLog ? { noLog: true } : {}),
    ...(request.rawText ? { rawText: true } : {}),
  };
}

/**
 * What a `noResend` request resolves on: `2xx` as always, and a `3xx` from
 * SAP's own endpoint, which is returned rather than followed.
 */
function admitsRedirects(status: number): boolean {
  return status >= 200 && status < 400;
}

/**
 * What an `admitNotModified` request resolves on: `2xx` as always, and a
 * `304 Not Modified` — SAP's answer to a conditional read, not a failure.
 */
function admitsNotModified(status: number): boolean {
  return (status >= 200 && status < 300) || status === 304;
}

/** Whether a thrown value is a refusal this connection marked `sessionLost`. */
export function carriesSessionLost(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'sessionLost' in error &&
    error.sessionLost === ADT_SESSION_ERROR.SESSION_REPLACED
  );
}

const DEAD_SESSION_PHRASES = [
  'session not found',
  'session timed out or not found',
  'session no longer exists',
];

/** A request's one credential retry (H5), spent by the first refusal it meets. */
interface CredentialRenewal {
  spent: boolean;
}

/** What a spent instance answers to `connect()`. Fixed words. */
function spentError(): Error & { code: string } {
  return sessionError(
    ADT_SESSION_ERROR.NOT_CONNECTED,
    "This connection's SAP session has ended (it was disconnected, logged off or lost); one connection instance is one session. Create a new connection for a new session.",
  );
}

abstract class AbstractAbapConnection
  implements
    AbapConnection,
    ISessionLifecycleAware,
    ICriticalSection,
    IRequestProfiling
{
  /**
   * Owns session state, admission and teardown ordering. Composed rather than
   * inherited: RfcAbapConnection implements the interface directly, so the two
   * transports share this unit instead of a base class.
   */
  protected readonly lifecycle = new SessionLifecycle();

  /**
   * The system's HTTP origin, read off an HTTP config's `url`. `undefined` for
   * an RFC config: an RFC destination states its address and has no URL, and
   * none is invented for it.
   */
  private readonly baseUrl: string | undefined;
  private sessionId: string | null = null;
  private sessionMode: 'stateless' | 'stateful' = 'stateless';

  /**
   * What this connection asks the server to report about its own processing.
   *
   * Sent on every request as `X-sap-adt-profiling`, which is what Eclipse does
   * — measured from an ADT 3.60.0 trace, where it rides on a stateless source
   * `PUT` as readily as on a lock. `null` stops asking.
   *
   * Settable because it is a request's business, not a session's, and because
   * a caller can already need something other than the default: a profiler run
   * in `@mcp-abap-adt/adt-clients` writes its own value today, by putting the
   * header in the request by hand. Nothing in this package reads the
   * `server-time=…` that comes back — but an investigation does, and this
   * session used it to establish that the unit is microseconds, so the default
   * stays on and the way to turn it off is this property rather than a fork.
   */
  private profilingRequest: string | null = 'server-time';
  /**
   * When true, requests are treated as part of an uninterruptible critical
   * section (e.g. a lock → modify → unlock chain). In this state a request
   * carries no deadline at all, not even the caller's: a client deadline closes
   * the socket, SAP then ends the request running on it — a write in it lost —
   * and what this side knew goes with it: whether the change was applied, and
   * the handle `unlock` needs, while the lock lives on in that session.
   */
  /**
   * The last goodbye this connection dispatched, so a caller can wait for it.
   *
   * `disconnect()` waits for the logoff to be written, not answered, for the
   * reason stated there. That is right for a teardown and wrong for a caller
   * who is about to `connect()` again: the next session opens while the
   * previous one's goodbye is still unanswered, and a caller who recycles in a
   * loop leaves one
   * abandoned session per iteration. Measured against E19 from
   * `@mcp-abap-adt/adt-clients`: a session every 1-2 seconds for a whole test
   * run, none of them released, each surviving to its 30-minute idle timeout.
   *
   * Keeping it costs nothing and is the only thing a caller can hold on to —
   * before this, the promise was created and dropped on the floor.
   */
  private goodbye: Promise<void> = Promise.resolve();
  /**
   * Whether `disconnect()` was called on this instance. A second call
   * rejects: `disconnect()` is called once per instance, and a caller that calls it
   * twice is told so rather than handed a success that waited for nothing.
   */
  private disconnectCalled = false;
  /**
   * Whether this instance's one SAP session has ended: it was disconnected,
   * a failed `connect()` logged off the session it had received, or the
   * session was lost (`raiseSessionLost`). One instance is one session —
   * after its logoff it is spent, and `connect()` refuses. A new session is a
   * new instance, which the consumer creates (its own factory, or
   * `createConnection`).
   */
  private spent = false;
  /**
   * Every logoff `endSession()` dispatched for this instance, merged: what
   * `disconnect()` waits for (the writes) and `flushGoodbye()` (the answers).
   */
  private ended: {
    answered: Promise<void>;
    written: Promise<void>;
  } | null = null;

  /**
   * The existing session this instance takes over at `connect()`, instead of
   * logging on: its cookies, as `sessionCookies()` handed them out. Dropped
   * once the takeover is attempted — a session is taken over once.
   */
  private resumeFrom: string | null;

  private inCriticalSection = false;
  /** Reference count for nested beginCriticalSection()/endCriticalSection() pairs. */
  private criticalSectionDepth = 0;
  /** The default release deadline, validated once at construction. */
  /**
   * The logoff for the session this connection last held, while it is on its
   * way. One, because a connection holds one session: `connect()` opens it and
   * `disconnect()` closes it, and how many connections to run is the caller's
   * business, not something to be tracked here.
   *
   * Carries the session id, not just the promise, so a release still in flight
   * for an EARLIER session is recognised as not being this one's — reusing it
   * was what left the second session of a reconnect never released at all.
   *
   * The id is the `SAP_SESSIONID` value — the ABAP session, the one locks are
   * bound to — never the cookie header: that header also carries `sap-XSRF_*`,
   * which rotates within one and the same session, so comparing headers made a
   * session stop recognising itself after a token refresh.
   */
  /**
   * How this server opens and gives back a session, decided by asking it rather
   * than by guessing which system it is. Set at establishment; until then the
   * on-prem mechanism, which is the one that needs no resource.
   */
  /**
   * The application server this session lives on, as the server named it.
   *
   * A session belongs to ONE application server. On a multi-node system a
   * request that lands on another gets another session — and a lock held on the
   * first is then dead through nobody's fault and no inactivity. Eclipse pins
   * itself with these headers; without them every request is a fresh throw of
   * the dice.
   *
   * Learned from `sap-adt-saplb` on a response, sent back as `saplb`. Cleared
   * with the rest of the session state: it names a server for a session that no
   * longer exists.
   */
  /**
   * Whether the preflight opened a session of its own.
   *
   * Distinct from "there are cookies": a failed establishment often leaves a
   * cookie from the 401 that rejected it, and that is debris, not a session.
   * Only a preflight answered with a session address opened one, and only that
   * is worth saying goodbye to when establishment then fails.
   */

  protected constructor(
    private readonly config: SapConfig,
    /**
     * Required, and constructed by the caller.
     *
     * There is no default to fall back to and nothing is worked out from the
     * config: the wire is a fact about the deployment, and a library that
     * picked one would be guessing at the thing this design exists to stop
     * guessing at. It also carries what the caller alone can wire — the
     * client, the address, agent options such as `ca` — which is why it
     * arrives built. The credential's TLS material is not among them: the
     * provider offers it to the wire at logon.
     */
    readonly transport: IAdtTransport,
    protected readonly logger: ILogger | null,
    sessionId?: string,
    /**
     * An existing session to take over instead of logging on: the cookies
     * `sessionCookies()` handed out for it. `connect()` then sends no logon
     * and asks SAP, without the credential, whether that session is alive.
     */
    session?: string,
  ) {
    // Fixed words: the session's cookies are never echoed.
    if (
      session !== undefined &&
      (typeof session !== 'string' || session.trim() === '')
    ) {
      throw new TypeError(
        'session: the cookies of an existing session, as sessionCookies() returned them; an empty one names no session.',
      );
    }
    this.resumeFrom = session ?? null;
    // Generate sessionId (used for sap-adt-connection-id header)
    this.sessionId = sessionId || randomUUID();

    // The HTTP origin of an HTTP config's URL (an unparsable one refused); an
    // RFC config has none.
    if (config.connectionType === 'rfc') {
      this.baseUrl = undefined;
    } else {
      try {
        this.baseUrl = new URL(config.url).origin;
      } catch (error) {
        // Not quoted: the URL may carry a user and a password.
        throw new Error(
          `Invalid URL in configuration: it could not be parsed (${factWords(error)})`,
        );
      }
    }

    this.logger?.debug(
      `AbstractAbapConnection - Session ID: ${this.sessionId.substring(0, 8)}...`,
    );
  }

  /**
   * Set session type (stateful or stateless)
   * Marks the requests that follow as `stateful` for the transport, which says
   * so on its own wire (over HTTP: `x-sap-adt-sessiontype: stateful` and the
   * context cookie; over RFC: nothing)
   * - stateful: SAP maintains session state between requests (locks, transactions)
   * - stateless: Each request is independent
   *
   * Whether the header actually goes out is the WIRE's: a system where the
   * stateful header makes the server store locks in session memory instead of
   * the enqueue table — BASIS 7.40 — is a different deployment, and a
   * deployment is a transport, not a flag on the connection.
   */
  setSessionType(type: 'stateful' | 'stateless'): void {
    this.sessionMode = type;
    this.logger?.debug(`Session type set to: ${type}`, {
      sessionId: this.sessionId?.substring(0, 8),
    });
  }

  /**
   * Get current session mode
   */
  getSessionMode(): 'stateless' | 'stateful' {
    return this.sessionMode;
  }

  /**
   * What to ask the server to report, or `null` to ask nothing.
   *
   * @param what the `X-sap-adt-profiling` value; `'server-time'` is Eclipse's.
   */
  setProfilingRequest(what: string | null): void {
    this.profilingRequest = what;
  }

  /** What this connection is currently asking for. */
  getProfilingRequest(): string | null {
    return this.profilingRequest;
  }

  /**
   * Enter an uninterruptible critical section.
   *
   * Call this BEFORE acquiring a lock (and pair it with endCriticalSection()
   * in a finally, AFTER unlocking). While in a critical section a request
   * carries no deadline — the caller's `timeout` is not applied — so a slow
   * PUT/activate/unlock is not cut mid-flight. A client deadline closes the
   * socket, and SAP then ends the request that was running on it (a write in
   * it lost); and it strands the caller: the outcome is unknown and the handle
   * `unlock` needs is gone, while the lock survives inside the ABAP session
   * that owns it.
   *
   * Nesting is reference-counted so nested begin/end pairs are safe.
   */
  beginCriticalSection(): void {
    this.criticalSectionDepth++;
    this.inCriticalSection = true;
    this.logger?.debug(
      `Entered critical section (depth ${this.criticalSectionDepth})`,
    );
  }

  /**
   * Leave the uninterruptible critical section. See beginCriticalSection().
   * Safe to call more times than begin (clamped at 0). The caller's own
   * per-request timeouts apply again once the outermost section ends.
   */
  endCriticalSection(): void {
    if (this.criticalSectionDepth > 0) {
      this.criticalSectionDepth--;
    }
    if (this.criticalSectionDepth === 0) {
      this.inCriticalSection = false;
    }
    this.logger?.debug(
      `Left critical section (depth ${this.criticalSectionDepth})`,
    );
  }

  /**
   * Whether requests are currently in an uninterruptible critical section.
   */
  isInCriticalSection(): boolean {
    return this.inCriticalSection;
  }

  /**
   * Set session ID
   * @deprecated Session ID is auto-generated, use setSessionType() to control session mode
   */
  setSessionId(sessionId: string): void {
    this.sessionId = sessionId;
    this.logger?.debug(`Session ID set to: ${sessionId.substring(0, 8)}...`);
  }

  /**
   * Get current session ID
   */
  getSessionId(): string | null {
    return this.sessionId;
  }

  getConfig(): SapConfig {
    return this.config;
  }

  /**
   * Establish the session for this auth type. Implementations do their own auth
   * preparation and fetch the CSRF token; connect() owns everything around it.
   */
  protected abstract establishSession(): Promise<void>;

  /**
   * Gets the credential ready before anything is sent.
   *
   * `connect()` calls it once, before the wire opens, so that a credential
   * which cannot get ready sends nothing and the wire's logon has something to
   * bring. Nothing prepares again afterwards: not the preflight, not
   * `establishSession()`, not the one more logon a refused one is given.
   */
  protected async prepareCredential(): Promise<void> {}

  /**
   * Establishes the session, once, under the lifecycle.
   *
   * Idempotent, and concurrent callers share one establishment: the transition
   * joins the tail of its own kind. A teardown requested while establishment
   * was in flight means the caller asked to stop, so usability is NOT published
   * and what was established is released — otherwise a slow connect would hand
   * back a session someone had already discarded.
   */
  async connect(): Promise<void> {
    // Captured HERE, not inside the transition: the callback runs when this
    // reaches the front of the queue, by which time a teardown the caller
    // requested afterwards has already bumped the epoch — and comparing it
    // against itself would let the connect publish a session the caller had
    // asked to stop. The baseline is "when the caller asked to connect".
    // One instance is one SAP session: once that session has ended — a
    // disconnect(), a failed connect() that logged it off, or a lost
    // session — the instance is spent, and a new session needs a new
    // instance.
    if (this.spent) throw spentError();
    const baselineEpoch = this.lifecycle.teardownEpoch;
    // A refused logon the connection did not answer with the provider's word
    // leaves without the wire's raw error (`outwardLogonError`).
    await this.connectOnce(baselineEpoch).catch((error: unknown) => {
      throw outwardLogonError(error);
    });
  }

  private async connectOnce(baselineEpoch: number): Promise<void> {
    await this.lifecycle.transition('connect', async () => {
      // Again here: a disconnect() queued ahead of this connect — called in
      // the same turn, before it — spends the instance only when its
      // transition runs, after the check at entry. Nothing is asked of the
      // credential on a spent instance.
      if (this.spent) throw spentError();
      if (this.lifecycle.connected) return;

      // Before the wire opens, so that a credential which cannot get ready
      // sends nothing and the wire's logon has something to bring.
      await this.prepareCredential();

      // An instance built on an existing session takes it over: no logon,
      // and SAP's answer to one request says whether the session is alive.
      if (this.resumeFrom !== null) {
        await this.resumeAndCommit(baselineEpoch);
        return;
      }

      // The wire logs on inside, through the context, and then the session is
      // established: one step, which a refused logon repeats once.
      try {
        await this.establishAndCommit(baselineEpoch);
      } catch (error) {
        const rejection = this.credentialRejection(error);
        // A failed establishment that ended a session it had received (a
        // cloud preflight's, say) has spent the instance: no second attempt
        // on it — the original failure is the answer.
        if (
          !(error instanceof WireLogonError) ||
          !rejection ||
          this.spent ||
          this.lifecycle.teardownEpoch !== baselineEpoch
        ) {
          throw error;
        }
        // The step's own failure path has already said goodbye to whatever
        // the wire opened and dropped what it held, so the second attempt
        // starts from nothing.
        await this.renewCredential(rejection, { spent: false });
        try {
          await this.establishAndCommit(baselineEpoch);
        } catch (again) {
          if (!(again instanceof WireLogonError)) throw again;
          throw new AuthRefusedError(
            refusedAgain('logon'),
            'logon',
            again.cause,
          );
        }
      }
    });
  }

  /**
   * Tears the session down. Never throws, and always settles.
   *
   * Tells the server the session is no longer needed, then clears the local
   * state. **When the server actually reclaims it is the server's business** —
   * possibly not until the next connect asks it for one — and nothing here
   * waits for that or depends on it. What matters is that the session stops
   * being counted against the user, which dropping the cookie alone does not
   * achieve: the server keeps it until its own timeout, so a process that
   * connects repeatedly leaves one behind every time. Measured on S/4HANA on-prem, 25 connects in a row: with the logoff,
   * 24-25 of them were given a session; without it, 2. A connection that gets
   * no session still answers `200` to a LOCK and hands back a handle the next
   * request cannot use, so the leak surfaces as a half-written object rather
   * than as anything about sessions.
   *
   * **Resolves once the logoff is WRITTEN, not answered.** The logoff's bytes
   * handed to the socket (over RFC: the close call returned) is the point a
   * caller needs: SAP queues a logoff behind a request still running in the
   * same stateful ABAP session and answers it only after — ~96 s in one
   * measurement, never in another — yet once it has arrived the ENQUEUE locks
   * go with it, even if the client is killed while waiting for the answer
   * (measured on an on-premise system, 2026-10-12; checked against 16.0.0 on 2026-10-13 with
   * the process exiting right after this resolved: the lock was free ~70 s
   * later, long before the idle timeout). A connection dropped WITHOUT a
   * logoff keeps its locks. So a caller about to exit awaits this, and one
   * that needs the answer awaits `flushGoodbye()` as well. The answer itself
   * is not waited for here, and nothing bounds the write with a timer of its
   * own: a server that never takes the bytes holds this until the socket
   * fails, and that failure is logged, not thrown. Finishing chains and
   * releasing locks stay the caller's to do BEFORE calling.
   *
   * **Called once per `connect()`.** A second call — while the first is still
   * writing, or after it — rejects with `ADT_SESSION_ERROR.NOT_CONNECTED`; the
   * first call is unaffected. A goodbye a failed `connect()` dispatched — to
   * the HTTP security session a connect failing after authentication leaves
   * alive — is written before that
   * `connect()` rejects, so a caller's `disconnect()` in its `finally` is the
   * first of that life and has nothing of it to wait for.
   *
   * **On an instance built on an existing session, without `connect()`**, this
   * logs that session off: the handed cookies go to the wire, and the logoff
   * is sent with them as for any instance — no request before it, no
   * credential, the provider's `prepare()` never called. A string naming no
   * `SAP_SESSIONID` sends nothing. The instance is spent either way.
   *
   * **Requests already in flight are not waited for, and the logoff ends the
   * session they are running on** — so they will start failing against a
   * session that no longer exists. That is the caller having asked to
   * disconnect, not a race, and it is a change from the version that only
   * dropped the cookie. Generation fencing (see `SessionLifecycle.isCurrent`)
   * keeps their results from reaching this connection either way.
   *
   * **The answer is not waited for.** This TELLS the server the session is
   * finished and does not act on the answer — whether and when the session is
   * freed is the server's affair, and with a request still running in it SAP
   * answers the logoff only once that request is done. Waiting for a reply
   * nobody reads would make a teardown as long as the longest request; the
   * write is what a caller needs, and `flushGoodbye()` is the wait for the
   * answer.
   */
  async disconnect(): Promise<void> {
    // Called once. A second call — while the first is writing its logoff, or
    // after — rejects, in fixed words: it has nothing to end and nothing to
    // wait for, and resolving would tell a caller about to exit that a logoff
    // it never waited for has left. The first call is unaffected.
    if (this.disconnectCalled) {
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'disconnect() was already called for this connection; call it once per instance',
      );
    }
    this.disconnectCalled = true;
    // Beyond that, nothing here throws. This method's place is a `finally` — a
    // connection that was connected must be disconnected — and an exception
    // raised there replaces the error that sent the caller into it.
    let written: Promise<void> = Promise.resolve();

    // Synchronous, at the call: admission shuts and the generation moves before
    // anything is queued, so a caller who has asked to disconnect cannot have
    // requests still going through while this waits its turn.
    this.lifecycle.beginTeardown({ origin: 'caller', sessionLost: false });

    await this.lifecycle.transition('disconnect', async () => {
      // Dispatched here; awaited below only until it is WRITTEN. The goodbye
      // carries no request timeout by design — a server that never answers
      // must not hold a teardown open — and its answer is not waited for.
      //
      // The context is taken now, while the session is still true: the clear
      // below runs while the close is suspended on its first await.
      const context = this.sessionContext();
      // An instance built on an existing session whose `connect()` never took
      // it over: the session is still the caller's handed string, held by
      // nothing. The wire is given its cookies — no request, no credential,
      // nothing asked of the provider — so the logoff below ends it as for any
      // instance: sent only when they name a live `SAP_SESSIONID`, without
      // `sap-contextid`. A caller ending a leftover session of a process that
      // is gone wants neither a probe nor a logon for it.
      if (this.resumeFrom !== null) {
        const session = this.resumeFrom;
        this.resumeFrom = null;
        this.seedHandedSession(session);
      }
      // Kept, not dropped: `flushGoodbye()` is how a caller who is about to
      // open a new connection waits for it. Rejections are absorbed here so that holding
      // the promise never turns a failed goodbye into an unhandled rejection —
      // the transport already logs what went wrong.
      // The terminal teardown: the logoff (when the wire holds a session),
      // the instance spent, and — merged with any logoff the connection
      // already sent on its own — the write the caller waits for and the
      // answer `flushGoodbye()` does.
      written = this.endSession(context).written;
      this.clearSessionState();
      this.lifecycle.markDisconnected();
    });
    // The point this resolves at: the logoff written. Awaited after the
    // transition, so the transition queue — a later connect() — is not held
    // by the write.
    await written;
  }

  /**
   * Puts the cookies of a handed session into the wire, as `resume()` seeds
   * its jar, and sends nothing: what the wire held goes first, and the
   * session's cookies arrive as a `Set-Cookie` the wire folds in through its
   * own `ingest()`. A wire whose session no cookie names (RFC) keeps nothing
   * of it, and its close then has nothing to end. Never throws — it is
   * reached from `disconnect()`: a custom wire that throws here is logged in
   * fixed words (the cookies are never echoed) and its close decides alone.
   */
  private seedHandedSession(session: string): void {
    try {
      this.transport.forgetSession();
      this.transport.ingest({
        'set-cookie': session
          .split(';')
          .map((entry) => entry.trim())
          .filter((entry) => entry !== ''),
      });
    } catch {
      this.logger?.debug(
        'Could not hand the session to the wire for its logoff',
      );
    }
  }

  /**
   * Wait for SAP's answer to the last dispatched goodbye.
   *
   * For the caller who ends a session and immediately opens another. Without
   * it the two overlap and the server keeps both; with it the previous session
   * is gone — or known not to be going — before the next one is asked for.
   *
   * **The bound is the caller's, and optional.** Without `timeoutMs` this waits
   * for the answer as long as it takes, and creates no timer: a timeout of the
   * library's own choosing is not one. With it, this waits at most that long
   * and then returns rather than throwing — "the goodbye has not answered yet"
   * is not a failure of the caller's next step. SAP answers a logoff queued
   * behind a running request only once that request is done (~96 s in one
   * measurement, never in another), so a caller that cannot wait that long
   * passes a budget.
   *
   * Never rejects: a failed goodbye is absorbed. Safe to call at any time:
   * with nothing dispatched it returns immediately.
   */
  async flushGoodbye(timeoutMs?: number): Promise<void> {
    if (timeoutMs === undefined) {
      await this.goodbye;
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.goodbye,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          // Never hold the process open for a goodbye nobody is waiting on.
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * The one terminal teardown of this instance's session: `disconnect()`, and
   * a failed `connect()` that had received a session.
   *
   * Dispatches the logoff — the wire snapshots its cookies synchronously,
   * without `sap-contextid`, and sends it only when it holds a live
   * `SAP_SESSIONID` — marks the instance spent, and keeps the logoff's write
   * and answer, merged with any earlier one of this instance, for
   * `disconnect()` and `flushGoodbye()`. The caller clears the cookies after.
   */
  private endSession(context: IAdtSessionContext): {
    answered: Promise<void>;
    written: Promise<void>;
  } {
    const goodbye = this.dispatchGoodbye(context);
    this.spent = true;
    const previous = this.ended;
    this.ended = previous
      ? {
          answered: Promise.all([previous.answered, goodbye.answered]).then(
            () => {},
          ),
          written: Promise.all([previous.written, goodbye.written]).then(
            () => {},
          ),
        }
      : goodbye;
    this.goodbye = this.ended.answered;
    return this.ended;
  }

  /**
   * Say goodbye to the session `context` describes, without waiting for it.
   *
   * The one way every goodbye is sent, so that each behaves the same: a
   * `close()` that rejects and one that throws synchronously — a custom wire
   * may write it as a plain function — are both logged and absorbed, and the
   * promise returned never rejects. Unguarded, a synchronous throw escaped
   * before any `.catch` was attached, replaced the error the caller was owed
   * and skipped the clearing that follows every call site.
   *
   * `close()` is CALLED here, synchronously, not deferred to a later turn: the
   * wires read the cookie jar and the affinity headers on their first line,
   * and every caller clears them right after this returns. A deferred call
   * would send the goodbye without the session it is ending.
   */
  private dispatchGoodbye(context: IAdtSessionContext): {
    /** The close over, answer included. Never rejects. */
    answered: Promise<void>;
    /** The goodbye written — or the close over, whichever comes first. */
    written: Promise<void>;
  } {
    let wroteIt!: () => void;
    const written = new Promise<void>((resolve) => {
      wroteIt = resolve;
    });
    let closing: Promise<void>;
    try {
      closing = Promise.resolve(this.transport.close(context, () => wroteIt()));
    } catch (error) {
      closing = Promise.reject(error);
    }
    const answered = closing.catch((error: unknown) => {
      if (context.noLog) return;
      this.logger?.debug(
        `Could not tell the server the session is finished: ${factWords(error)}`,
      );
    });
    // A close that is over is past its write: it sent nothing, it failed to
    // send — logged above, and reported by `answered` settling — or its wire
    // does not tell the write apart (RFC, a custom wire).
    void answered.then(wroteIt);
    return { answered, written };
  }

  isConnected(): boolean {
    return this.lifecycle.connected;
  }

  /**
   * Fingerprint of the SAP-side session, or null when none is known.
   *
   * `null` is NOT a statement about the connection. Two situations produce it:
   * no session exists, or the connection is live over a server that issued no
   * session cookie. Use {@link isConnected} for connection state.
   *
   * It follows that null → non-null is not a replacement but an identity being
   * learned; only a CHANGED value means the session we had is gone.
   */
  getSessionIdentity(): string | null {
    return this.lifecycle.identity;
  }

  /**
   * What a session strategy is given: enough to make one request and to prove
   * the session is ours, and nothing else. It cannot reach session state, so a
   * strategy can neither mark this connection connected nor tear it down.
   */

  /**
   * Ask the server to open a session before the establishing call needs one.
   *
   * The strategy is chosen by what the server publishes, not by which system we
   * believe it to be: ABAP Cloud offers a session resource and issues
   * `SAP_SESSIONID` to whoever asks for one — with `x-sap-security-session:
   * create` — while on-prem has no such resource and its session arrives with
   * the establishing request. Believing cloud simply "issues no SAP_SESSIONID"
   * is what happens when nobody asks.
   */

  /**
   * What a wire needs from this connection to get a session, or give one back.
   *
   * A snapshot in the sense that matters: a close is dispatched without being
   * awaited, so nothing here may read the connection again once the teardown
   * has cleared it.
   */
  protected sessionContext(): IAdtSessionContext {
    return {
      authorize: (headers) => this.credentialHeaders(headers),
      logon: (target) => this.logon(target),
      extraHeaders: { 'sap-adt-connection-id': this.getSessionId() ?? '' },
      observe: (headers) =>
        this.observeResponse(headers as Record<string, unknown>),
    };
  }

  /**
   * Establishes a session and publishes it — but only if nobody asked to stop
   * meanwhile.
   *
   * The epoch is checked BEFORE, so a teardown already requested costs no round
   * trip, and AFTER, because establishment takes time and a caller can ask to
   * stop during it. Checking only before is the defect this exists to prevent:
   * markConnected() would then clear the teardown state and hand back a session
   * the caller had already discarded.
   *
   * Shared by connect() and its one more attempt after a refused logon rather
   * than written twice — the two would drift apart, as they did once before.
   */
  private async establishAndCommit(baselineEpoch: number): Promise<void> {
    // Every establishment attempt, the internal retry included: a spent
    // instance opens no session.
    if (this.spent) throw spentError();
    if (this.lifecycle.teardownEpoch !== baselineEpoch) {
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'Establishment abandoned: a teardown was requested for this connection',
      );
    }

    // Whatever session arrives from here is one we are deliberately
    // establishing, so it must not read as a replacement: the identity policy
    // treats a changed fingerprint as fatal, and it cannot tell our own
    // re-establishment from a session taken out from under us. Forgetting first
    // makes the new fingerprint `established`, which is what it is.
    this.lifecycle.forgetIdentity();
    try {
      // Before the establishing call, because on a system that has one this is
      // what creates the session the rest of the connection runs in — and the
      // cookies it sets are the ones the establishing call must carry. The wire
      // logs on first, through the context, before anything is sent.
      await this.transport.open(this.sessionContext());
      // Forgotten again, because the open was OURS. Establishment is now two
      // requests where it used to be one, and the identity policy answers "did
      // the server move us to a different session while we were working" — a
      // question that has no meaning between two calls we make ourselves to set
      // this session up. The identity that counts is taken at the end, from the
      // cookies we finish with.
      this.lifecycle.forgetIdentity();
      await this.establishSession();
    } catch (error) {
      // A failed establishment leaves debris that poisons the next attempt: the
      // 401 that rejected us may still have carried a Set-Cookie, and every
      // subclass treats a cookie as proof that auth is already settled —
      // a credential that sees a cookie may skip its own header. So the next
      // connect() would go out with NO credentials at all, and be rejected for
      // a reason that has nothing to do with why the first one failed.
      //
      // Safe to clear here, unlike the abandonment path below: establishSession()
      // threw, so no session was published, and admission requires a connected
      // lifecycle — nothing can be in flight over what this drops.
      //
      // But say goodbye FIRST. The preflight may already have opened a session
      // — on cloud it does, and the SAP_SESSIONID is in the cookies about to be
      // dropped — and establishing can still fail after it, on a credential the
      // preflight never used. Clearing without telling the server would leak
      // exactly the session this release exists to stop leaking, and leave it
      // unreachable: the connection is not connected, so disconnect() sends
      // nothing, and the cookie that was the only permission to close it is
      // gone. The transport is a snapshot, so this survives the clearing that
      // follows it.
      // Only when the preflight opened one. A cookie left by the 401 that
      // rejected us is debris, not a session, and telling the server we are
      // finished with something we never had sends a request nobody asked for
      // — into the middle of an authentication exchange, in the case that found
      // this.
      // Whether there is anything to say is the wire's to know, and both
      // shipped wires answer by one rule: a logoff iff they hold a non-empty
      // SAP_SESSIONID they received, whatever the status that brought it — a
      // 404/403 at logon carries one (a live security session), a 401's
      // debris cookie does not. Reached only when connect() as a whole failed:
      // a 404 on core discovery is not that, its fallback runs in the same
      // session. The connection asks, and each wire answers by doing nothing
      // when it has nothing.
      // Its failure is absorbed, a synchronous throw included: a wire's
      // close() may reject — its context.authorize throws when the provider
      // refuses — and nobody awaits this one. A throw that escaped here would
      // replace the establishment error and skip the clearing below.
      // A session was held — the wire's logoff gate — so this ends it, and
      // the instance is spent; with none held, nothing is sent and connect()
      // may be retried.
      const goodbye =
        this.transport.sessionFingerprint().size > 0
          ? this.endSession(this.sessionContext())
          : this.dispatchGoodbye(this.sessionContext());
      this.invalidateSession();
      // And the identity with it. The rejecting response was still observed, so
      // its cookie was recorded as a session that had just been established —
      // leaving getSessionIdentity() naming a session that never existed while
      // isConnected() says false. Two answers to one question is worse than
      // either.
      this.lifecycle.markDisconnected();
      // The goodbye is the connector's own, so connect() rejects only once it
      // is WRITTEN: a caller that exits on the error must not lose it. When
      // the wire dispatches none (nothing to end), this resolves at once.
      // A failure after authentication leaves a live HTTP security session
      // (ICF, SAP_SESSIONID) on both wires: the cloud preflight opens one
      // (BTP trial, 2026-10-12), and on-prem an authenticated error answer
      // still sets a live SAP_SESSIONID (measured on an on-premise system, 2026-10-13: 404 and
      // 403 each did; ABAP code: CL_HTTP_SERVER_NET->authentication creates
      // it before any handler runs, send_response sets the cookie whatever
      // the status). A failed connect() takes no ENQUEUE lock. The answer is not
      // waited for, as a teardown does not wait for one; its failure was
      // absorbed above, so nothing goes unhandled.
      // With the instance's earlier logoff, when it sent one: a session the
      // establishment found replaced was logged off as it was found
      // (`applyIdentityPolicy`), and this connect() is what it failed.
      await Promise.all([goodbye.written, this.ended?.written]);
      throw error;
    }

    if (this.lifecycle.teardownEpoch !== baselineEpoch) {
      // Abandon WITHOUT clearing: the teardown that bumped the epoch is already
      // queued, and it clears after draining. Clearing here would pull cookies,
      // the CSRF token and the axios instance out from under a request that is
      // still in flight — breaking the guarantee this whole change rests on,
      // from inside the guard meant to protect it.
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'Establishment abandoned: a teardown was requested while it was in flight',
      );
    }

    // The session IS the SAP_SESSIONID the server issued; our own session id is
    // a conversation label we generate and says nothing about what exists on
    // the other side. An empty fingerprint therefore means the server opened no
    // session — on-prem it answers with `sap-XSRF_*` instead once enough
    // sessions are already open for the user — and such a connection still gets
    // `200` for a LOCK and hands back a handle the next request cannot use.
    //
    // SAP_SESSIONID names the ABAP session — the one locks are bound to. Its
    // absence is therefore not a transport problem: the HTTP side is fine, the
    // cookies are here, and stateless requests will work. What is missing is any
    // ABAP session known to this connection, so there is nothing a lock could be
    // bound to and every lock taken over it is dead the moment it is issued.
    //
    // Checked rather than assumed: a connection that got no cookie was held open
    // against an on-prem system and the session list showed nothing for it,
    // while one that got a cookie appeared there.
    //
    // Which is why this refuses to connect rather than warning. There is no
    // count to plan around — the same system allowed 21 sessions one day and
    // refused an eleventh the next — so a caller cannot avoid the condition by
    // being frugal, and the only reliable signal is whether THIS connect got a
    // session. Reported with its cause; recovering is the caller's call, and
    // nothing here retries on anyone's behalf.
    //
    // Reported, not decided on. A session that was not opened is a condition on
    // the server, and what to do about it — wait, retry, release sessions this
    // user still holds, carry on read-only over a fresh connection — depends on
    // things only the caller knows. So it is raised where the caller can catch
    // it, with enough in the message to act on, and nothing is retried here.
    //
    // Every transport, not only basic: splitting by authentication type would
    // encode a guess about cloud ABAP, whose ADT endpoint would not answer the
    // bearer obtainable here, so the question stayed open. If a cloud system
    // turns out to hold sessions without issuing this cookie, this is the rule
    // to revisit — and it will say so loudly rather than fail quietly.
    if (!this.transport.sessionEstablished()) {
      // Goodbye first, for the same reason the catch above does it: the
      // preflight may have opened a session — on cloud it does — and this path
      // is about to drop the cookies that are the only permission to close it.
      // Refusing to connect must not leak the session the refusal is about.
      // Written before connect() rejects, as above, when the wire sends one.
      // A shipped wire sends none here: this path means the wire holds no
      // SAP_SESSIONID, and without it the logoff would end nothing —
      // CL_HTTP_SERVER_NET->if_http_server~logoff terminates the security
      // session only when that cookie is present (an on-premise system's ABAP code). A custom
      // wire's close() may still send one, and is waited for. Its answer is not waited for, and a close that throws or
      // rejects is logged and absorbed.
      // No session held — that is what this path means — so nothing was
      // logged off, and the instance stays usable: connect() may be retried.
      const goodbye = this.dispatchGoodbye(this.sessionContext());
      this.invalidateSession();
      this.lifecycle.forgetIdentity();
      this.lifecycle.markDisconnected();
      await goodbye.written;
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        `The server authenticated the request but opened no ABAP session: the ${this.transport.kind} wire reports it is on none, so there is nothing for a lock to be bound to. The wire itself is fine — the request was carried and answered — which is why this is not a transport failure and does not look like one. ` +
          'Stateless reads would still work over it, but a lock, and any write under that lock, is dead the moment it is issued. ' +
          'The usual cause is the system declining to open another session for this user: they are limited per user, shared with every other tool logged on as them, and released either by disconnecting or by their own idle timeout. ' +
          'Whether to wait, retry, or release sessions this user still holds is yours to decide — this library does not retry on your behalf.',
      );
    }

    this.lifecycle.markConnected(this.sessionFingerprint());
  }

  /**
   * Takes over the session `resumeFrom` names, and publishes it — the
   * counterpart of `establishAndCommit` for an instance built on an existing
   * session.
   *
   * No logon: the wire makes one request in that session without the
   * credential (`IAdtTransport.resume`). Alive, the session is this
   * instance's — its `SAP_SESSIONID`, and its `sap-contextid` when the caller
   * kept one — and `disconnect()` logs it off as for any instance. Gone, or
   * any answer that is not the session's: `connect()` rejects with SAP's
   * answer as it is, nothing is logged off — nothing was opened — and the
   * instance is spent.
   */
  private async resumeAndCommit(baselineEpoch: number): Promise<void> {
    if (this.spent) throw spentError();
    if (this.lifecycle.teardownEpoch !== baselineEpoch) {
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'Establishment abandoned: a teardown was requested for this connection',
      );
    }
    const session = this.resumeFrom as string;
    this.resumeFrom = null;
    this.lifecycle.forgetIdentity();
    try {
      await this.transport.resume(this.sessionContext(), session);
    } catch (error) {
      // Nothing was opened, so nothing is logged off: the session was the
      // caller's, and whatever it is now, it stays theirs. What the wire was
      // seeded with goes, and the instance is spent.
      this.spent = true;
      this.invalidateSession();
      this.lifecycle.markDisconnected();
      throw error;
    }
    if (this.lifecycle.teardownEpoch !== baselineEpoch) {
      // As in `establishAndCommit`: the queued teardown clears, and — the
      // session now being this instance's — logs it off.
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'Establishment abandoned: a teardown was requested while it was in flight',
      );
    }
    this.lifecycle.markConnected(this.sessionFingerprint());
  }

  /** The teardown epoch, for a recovery to capture before it starts. */
  protected get teardownEpoch(): number {
    return this.lifecycle.teardownEpoch;
  }

  /**
   * Which session the connection is on now.
   *
   * Moves whenever the session does. A response that comes back carrying an
   * older one belongs to a session that has already been replaced, and must not
   * be acted on as if it said something about the current one.
   */
  protected get sessionGeneration(): number {
    return this.lifecycle.sessionGeneration;
  }

  /**
   * Raises a session-lost teardown from inside request handling.
   *
   * There are exactly two things that can cost us the ABAP session, and they
   * were found one at a time precisely because they were written apart. They go
   * through here so a third joins the list instead of inventing its own
   * sequence:
   *
   *   - the server says the session is gone (a dead-session response);
   *   - the tracked cookie changed under us.
   *
   * A renewed credential is not one: the session survives a renewal, and a
   * resend that finds it replaced is the second case.
   *
   * `internal` origin, so it does not cancel the recovery that raised it, and
   * `sessionLost`, so admission shuts at once and the identity is dropped
   * immediately — a later comparison must see the change, and on a dead session
   * the cookie is unchanged, so only the state can tell.
   *
   * Does not await: it is called from inside a request, and the cleanup must not
   * wait for the very request that raised it.
   */
  protected raiseSessionLost(
    reason: string,
    /** Lost by a `noLog` request's answer: the caller is told, nothing logged. */
    quiet = false,
    /** The prefix of the request whose answer showed the loss, when one did. */
    tag?: string,
  ): void {
    // The instance's one session is gone: it is spent, as after disconnect().
    // Nothing else is decided here — the caller is told, and decides. The
    // verdict first, then the word: a logger that throws cannot undo it.
    this.spent = true;
    this.lifecycle.beginTeardown({ origin: 'internal', sessionLost: true });
    void this.lifecycle.transition('cleanup', async () => {
      this.clearSessionState();
      this.lifecycle.markDisconnected();
    });
    if (!quiet) {
      this.logQuietly(() =>
        this.logger?.warn(tagged(tag, `Session lost: ${reason}`)),
      );
    }
  }

  /**
   * A log line on a failure path: a logger that throws must not replace the
   * failure being reported — a session verdict, the wire's error with its
   * `rfc` — so its throw is dropped. There is nowhere left to say so.
   */
  private logQuietly(write: () => void): void {
    try {
      write();
    } catch {
      // The failure being reported outranks the logger's.
    }
  }

  /**
   * Whether an error is this connection's own verdict about the session rather
   * than something the server said about a request.
   *
   * A retry path that swallows one of these and rethrows the original error
   * turns "your lock is dead" back into "your request 403'd", which is the very
   * information the caller needs and the only one it cannot recover itself.
   */
  protected isSessionVerdict(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return (
      code === ADT_SESSION_ERROR.SESSION_REPLACED ||
      code === ADT_SESSION_ERROR.NOT_CONNECTED ||
      code === ADT_SESSION_ERROR.RELEASE_PENDING ||
      carriesSessionLost(error)
    );
  }

  /**
   * Folds a response into the session state AND acts on what it means, in one
   * step.
   *
   * Never call updateCookiesFromResponse() directly: it MUTATES the fingerprint,
   * so discarding its classification absorbs a replacement silently and every
   * later check reads `unchanged`. That is one call site forgetting, and it
   * happened — on the error path and on every retry response.
   */
  protected observeResponse(
    headers?: Record<string, unknown>,
    generation?: number,
    /**
     * The answer is an attempt of a stateless caller's request: a replacement
     * it shows loses the session as always, and the answer is then the
     * caller's — `'lost'` is returned instead of the throw. Not given for the
     * connection's own exchanges and for stateful requests.
     */
    keepAnswer = false,
    /** The answer is a `noLog` request's: the wire logs nothing of it. */
    quiet = false,
    /** The prefix of the request this answers; absent for the connection's own exchanges. */
    tag?: string,
  ): SessionObservation {
    // Fenced by SESSION GENERATION, not by the teardown epoch. Only a
    // caller-initiated teardown moves the epoch — a recovery deliberately does
    // not — so after a session loss and a successful recovery, a request from
    // the dead session carries the same epoch as the new one and would sail
    // straight through. The generation moves whenever the current session does.
    //
    // `undefined` means "not issued against a session": the CSRF fetch during
    // connect() has no lease and must apply, since it is establishing the very
    // session this would compare against.
    if (
      generation !== undefined &&
      generation !== this.lifecycle.sessionGeneration
    ) {
      // `noLog`: the request's one line is its quiet one.
      if (!quiet) {
        this.logger?.debug(
          tagged(
            tag,
            'Ignoring a response from a previous session: its effects are fenced',
          ),
        );
      }
      return 'kept';
    }
    // The wire folds the response into its own state; what the change MEANS
    // is decided here, because it is a question about the session's lifetime.
    if (quiet) this.transport.ingest(headers, { noLog: true });
    else this.transport.ingest(headers);
    return this.applyIdentityPolicy(
      this.lifecycle.observe(this.transport.sessionFingerprint()),
      keepAnswer,
      quiet,
      tag,
    );
  }

  /**
   * Acts on what a response said about the session identity.
   *
   * A replacement is always fatal, and that is a narrowing: an earlier version
   * tolerated it "when no lock is held", deciding from the connection's own
   * lock windows. Those are gone, and rightly — this layer does not know that a
   * lock exists, what object it covers or what would release it. Locks are
   * tracked a layer up, per object, by the code that took them.
   *
   * So the rule is written from what this layer CAN know: the ABAP session we
   * were speaking to is not the one we are speaking to now. Anything the caller
   * held against the old one is dead, and continuing quietly would hand them a
   * session they never opened — the failure this whole design exists to prevent.
   * Being wrong in this direction costs a reconnect; being wrong the other way
   * costs a lock nobody can find.
   */
  private applyIdentityPolicy(
    classification: 'unchanged' | 'established' | 'replaced',
    keepAnswer: boolean,
    /** A `noLog` request's answer: the loss and its logoff write no line. */
    quiet = false,
    tag?: string,
  ): SessionObservation {
    if (classification !== 'replaced') return 'kept';

    // The answer that replaced the session brought a session of its own,
    // which SAP opened and which nothing here will ever use: it is logged off
    // now, while the wire still holds its cookie, as `disconnect()` logs off
    // any session — its `SAP_SESSIONID`, no `sap-contextid`, the answer not
    // read. The loss clears the cookies next, so a later `disconnect()` has
    // none to send, and without this the replacing session stayed in SM05
    // until its idle timeout — one per replacement. The old session is SAP's
    // to have ended. Kept with the instance's goodbye: `disconnect()` waits
    // for its write, `flushGoodbye()` for its answer — and a `connect()` this
    // replacement fails rejects only once it is written.
    //
    // The cookies go at once, as `disconnect()` drops them right after its
    // logoff: the wire took its snapshot synchronously, and any other path
    // that would end the session — a failed `connect()`'s logoff above all —
    // must find nothing left to send, or the same session is logged off twice.
    this.endSession(
      quiet ? { ...this.sessionContext(), noLog: true } : this.sessionContext(),
    );
    this.clearSessionState();
    this.raiseSessionLost('the session cookie changed under us', quiet, tag);
    // A stateless request's answer is SAP's, and valid: it is returned, marked,
    // the session already lost (fr0ster/mcp-abap-adt#354). Nothing is sent
    // again for it. A stateful request — the one a lock is taken and released
    // in — and the connection's own exchanges keep failing loudly.
    if (keepAnswer) return 'lost';
    throw sessionError(
      ADT_SESSION_ERROR.SESSION_REPLACED,
      'The SAP session this connection was using is gone and the requests are now on a different one; anything held against the old session — a lock and any write under it — is dead. ' +
        'The server does not swap sessions on a whim: the usual causes are the session idling out (the timeout is idle-based, so a quiet connection loses it while a busy one does not) or a request landing on a different application server. ' +
        'What to do about it is yours: re-establish and redo the work, or fail the operation. Nothing is retried here.',
    );
  }

  /**
   * Whether the server is telling us the session it was given no longer exists.
   *
   * One on-prem system answered HTTP 400 with "Session not found", answered in ~60 ms
   * with the cookie present — which is why identity comparison cannot see this:
   * the cookie, and therefore the fingerprint, is completely unchanged. The
   * wording varies by landscape; SAP ICM also reports a timed-out or missing
   * session with the phrases below.
   */
  private isDeadSessionResponse(error: unknown): boolean {
    const refusal = refusalOf(error);
    if (!refusal) return false;
    if (refusal.status !== 400) return false;

    const text = [
      refusal.statusText,
      typeof refusal.data === 'string' ? refusal.data : '',
    ]
      .join(' ')
      .toLowerCase();
    return DEAD_SESSION_PHRASES.some((phrase) => text.includes(phrase));
  }

  /** Drops everything that described the session. Not a lifecycle transition. */
  private clearSessionState(): void {
    this.setCsrfToken(null);
    // Cookies, the fingerprint and the application server are the wire's, and
    // it gives them back together — a server named for a session that no
    // longer exists is as stale as the cookie that addressed it.
    this.transport.forgetSession();
    // Note: baseUrl is not reset as it's derived from immutable config
  }

  /**
   * The session-bearing cookies, and only those.
   *
   * `sap-XSRF_*` is excluded deliberately: it changes on a token refresh WITHIN
   * the same session, so including it would report an ordinary refresh as a new
   * session and fail exactly where nothing is wrong. `sap-usercontext` is ours,
   * overwritten on every response.
   */
  protected sessionFingerprint(): Map<string, string> {
    return this.transport.sessionFingerprint();
  }

  /**
   * The cookies of this instance's SAP session, for the caller to keep: the
   * string `createConnection({ …, session })` takes to build a later instance
   * on the same session. `null` before a session, after it ended, and over
   * RFC, whose session is a conversation no cookie names.
   *
   * It authenticates as the session's user for as long as the session lives:
   * keep it as a secret. Nothing here logs it.
   */
  sessionCookies(): string | null {
    return this.transport.sessionCookies();
  }

  /** The system's HTTP origin; `undefined` over RFC, which has none. */
  async getBaseUrl(): Promise<string | undefined> {
    return this.baseUrl;
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    await this.credentialHeaders(headers);
    return headers;
  }

  /**
   * What every request carries from the credential. On every path, the
   * establishing call included.
   *
   * Not the client. It used to be written here as `X-SAP-Client`, a header
   * ABAP ignores; the client is the wire's to address — the HTTP wire with the
   * `sap-client` header and the `sap-usercontext` cookie, the RFC wire at its
   * logon — because how a system is told its client is a fact about the wire.
   */
  protected async credentialHeaders(
    headers: Record<string, string>,
  ): Promise<void> {
    await this.authorizeRequest(headers);
  }

  /**
   * The credential writes what this request carries into `headers`. Asked per
   * attempt, never held. Throws when the credential refuses. The base has no
   * credential and writes nothing.
   */
  protected async authorizeRequest(
    _headers: Record<string, string>,
  ): Promise<void> {}

  /**
   * A logon is being made; the credential says what it brings. Throws when the
   * credential refuses. The base has no credential and brings nothing.
   */
  protected async logon(_target: ILogonTarget): Promise<void> {}

  /**
   * The system refused the credential. The answer is the credential's: Ok
   * means it renewed and one more attempt is worth making; `thrown`, when
   * present, is what the provider threw instead of answering. The base has
   * nothing to renew.
   */
  protected async credentialRejected(
    _rejection: IAuthRejection,
  ): Promise<GuardedAnswer> {
    return { outcome: { ok: false, refusal: NO_CREDENTIAL_TO_RENEW } };
  }

  // The defaults are IAdtWireResponse's (`unknown`). IAbapConnection
  // (interfaces-adt-connection 5) takes no type parameter; this generic
  // implementation is assignable to it, and its callers keep their signature.
  async makeAdtRequest<T = unknown, D = unknown>(
    options: AbapRequestOptions,
  ): Promise<IAdtWireResponse<T, D>> {
    // Admission first, synchronously, before any await: the check and the
    // count must happen in one step, or a request could be admitted and still
    // be invisible to a teardown draining at that instant. Throws
    // NOT_CONNECTED when the caller never connected, or when a teardown has
    // shut the door.
    const lease = this.lifecycle.admitRequest();
    try {
      const response = await this.performRequest<T, D>(options, lease);
      // `rawText`: the caller's view, and only the caller's — everything
      // inside has read the answer by now.
      if (options.rawText) toCallerView(response);
      return response;
    } catch (error) {
      const outward = outwardLogonError(error);
      if (options.rawText) {
        const refusal = refusalOf(outward);
        if (refusal) toCallerView(refusal);
      }
      throw outward;
    } finally {
      lease.release();
    }
  }

  /**
   * A request's own headers, before the credential's: `Accept`, the caller's,
   * the connection id, the request id (the caller's, else `mintedRequestId`)
   * and the profiling request — read from what the caller and the connection
   * hold at the call. Pure: the tag of a line written before a request's
   * headers are built is read from a second call, and nothing of that call is
   * sent.
   */
  private ownRequestHeaders(
    customHeaders: Record<string, string> | undefined,
    mintedRequestId: string,
  ): Record<string, string> {
    const requestHeaders: Record<string, string> = {};
    if (!customHeaders?.Accept) {
      requestHeaders.Accept =
        'application/xml, application/json, text/plain, */*';
    }

    // Add custom headers (but they won't override auth/cookies)
    if (customHeaders) {
      Object.assign(requestHeaders, customHeaders);
    }

    // ALWAYS add sap-adt-connection-id header (connectionId is sent for ALL session types)
    if (this.sessionId) {
      requestHeaders['sap-adt-connection-id'] = this.sessionId;
    }

    // A request id identifies the **request**, so every request gets a fresh
    // one. It used to be written only in the stateful branch, which was
    // invisible while every write happened inside a lock window — the window
    // was stateful, so the writes carried it. `@mcp-abap-adt/adt-clients` has
    // since narrowed stateful to the `LOCK` and the `UNLOCK`, and the writes
    // silently lost the header as a side effect. Eclipse sends it on
    // everything: measured on ADT 3.60.0, a stateless source `PUT` carries
    // `sap-adt-request-id` and `X-sap-adt-profiling` and no session type at all.
    //
    // **A default, not an override.** The caller's headers were copied in
    // above, and a caller who names either of these means it: `adt-clients`
    // passes its own id to `getDiscovery({ requestId })` so the id it logs is
    // the id on the wire, and a profiler run asks for something other than
    // `server-time`. Replacing those would break the correlation the caller
    // asked for, silently. The name is matched without case because HTTP does
    // not distinguish it and callers spell it both ways.
    if (!hasHeader(requestHeaders, 'sap-adt-request-id')) {
      requestHeaders['sap-adt-request-id'] = mintedRequestId;
    }
    if (
      this.profilingRequest !== null &&
      !hasHeader(requestHeaders, 'x-sap-adt-profiling')
    ) {
      requestHeaders['X-sap-adt-profiling'] = this.profilingRequest;
    }
    return requestHeaders;
  }

  private async performRequest<T, D>(
    options: AbapRequestOptions,
    lease: Pick<RequestLease, 'generation'>,
  ): Promise<IAdtWireResponse<T, D>> {
    const {
      url: endpoint,
      method,
      timeout,
      data,
      params,
      headers: customHeaders,
    } = options;
    const normalizedMethod = method.toUpperCase();

    // The PATH, not an address. Which server it belongs in front of — or
    // whether it belongs in front of one at all — is the wire's to say.
    const requestUrl = endpoint;

    const mutation =
      normalizedMethod === 'POST' ||
      normalizedMethod === 'PUT' ||
      normalizedMethod === 'DELETE';

    // One per request (H5): whichever of the upfront token fetch or a later
    // rejection meets a refused credential first spends it, and a second
    // refusal anywhere in the same request is the verdict.
    const renewal: CredentialRenewal = { spent: false };

    // The request id this request is sent with unless the caller names its
    // own. Minted before the upfront CSRF fetch, so a line written before the
    // request's headers are built — the fetch's — names the ids the request
    // will be built with; nothing else about the request moves.
    const mintedRequestId = randomUUID().replace(/-/g, '');
    // Read once, when first needed, and reused: the ids are the ones the
    // request will be built with, before any credential writes — nothing has
    // been sent yet.
    let earlyTag: string | undefined;
    const tagBeforeHeaders = (): string => {
      earlyTag ??= connectionTag(
        this.ownRequestHeaders(customHeaders, mintedRequestId),
      );
      return earlyTag;
    };

    try {
      // Whether the request may go there at all, before anything is done for
      // it: no credential is asked and no token fetched for an address the
      // wire does not send to.
      this.transport.admitAddress?.(requestUrl);

      // Get the wire ready for a mutation before sending it. A failure of the
      // exchange itself does not stop the request — the CSRF recovery below
      // handles a token that is missing — but a refused credential does.
      if (mutation && !this.transport.csrfToken()) {
        await this.readyWireUpfront(renewal, lease, {
          ...flagsOf(options),
          tag: tagBeforeHeaders(),
        });
      }
    } catch (error) {
      // `noLog`: a request that ends before it is sent still writes its
      // one quiet line — the fetch's answer is the request's.
      if (options.noLog) {
        this.logQuietly(() => {
          const quiet = quietLine(
            normalizedMethod,
            endpoint,
            refusalOf(error) ?? undefined,
          );
          this.logger?.error(
            tagged(tagBeforeHeaders(), quiet.line),
            quiet.facts,
          );
        });
      }
      throw error;
    }

    // The request's own headers: everything but the credential's, which is
    // written fresh onto a copy of these for every attempt (`authorizedFrom`).
    // Built here, after the upfront CSRF fetch, from what the caller and the
    // connection hold now.
    const requestHeaders = this.ownRequestHeaders(
      customHeaders,
      mintedRequestId,
    );

    // The session mode is NOT a header here. How a request asks for the
    // stateful session is the wire's: HTTP says it with
    // `x-sap-adt-sessiontype: stateful` and the context cookie, RFC with
    // neither. It travels as `stateful` on the request below, and each
    // transport expresses it its own way.

    // Read once: the wire is asked what it holds, and the same value is what
    // goes on the header.
    const presented = this.transport.csrfToken();
    if (mutation && presented) {
      requestHeaders['x-csrf-token'] = presented;
    }

    // No cookies and no affinity headers here. Both are the wire's own state,
    // and the wire puts them on the requests it sends — a connection that
    // threaded them would be threading them for every transport, including one
    // that has neither.

    if ((normalizedMethod === 'POST' || normalizedMethod === 'PUT') && data) {
      if (typeof data === 'string' && !requestHeaders['Content-Type']) {
        if (
          requestUrl.includes('/usageReferences') &&
          data.includes('usageReferenceRequest')
        ) {
          requestHeaders['Content-Type'] =
            'application/vnd.sap.adt.repository.usagereferences.request.v1+xml';
          requestHeaders.Accept =
            'application/vnd.sap.adt.repository.usagereferences.result.v1+xml';
        } else {
          requestHeaders['Content-Type'] = 'text/plain; charset=utf-8';
        }
      }
    }

    // The only deadline a request carries is the caller's own, and inside an
    // uninterruptible critical section (lock → modify → unlock) not even that:
    // a client deadline closes the socket, SAP then ends the request running
    // on it — a write in it lost — and the outcome is unknown, the unlock
    // handle lost while the lock stays held in that session. Decided once for
    // the whole request: the retry paths below reuse requestConfig.
    const callerTimeout = this.inCriticalSection ? undefined : timeout;

    const requestConfig: IAdtTransportRequest = {
      method: normalizedMethod,
      url: requestUrl,
      // What the credential writes outranks the caller's custom headers, and
      // is written anew for every resend below; the wire's session token and
      // the request's content negotiation outrank it (`authorizedFrom`).
      // A provider that answers after the session went away answers for a
      // request that no longer has one.
      headers: await this.authorizedFrom(requestHeaders).catch(
        (error: unknown) => {
          throw this.staleOr(error, lease);
        },
      ),
      ...(callerTimeout !== undefined ? { timeout: callerTimeout } : {}),
      // `unknown` on the caller's options, a record on the seam: the two
      // transports serialise a query differently and both need the pairs.
      params: params as Record<string, unknown> | undefined,
      // `stateless` wins over the session mode, for this request alone: the
      // mode itself is not touched, so the next ordinary request follows it.
      stateful: !options.stateless && this.sessionMode === 'stateful',
      ...(options.stateless ? { stateless: true } : {}),
      // `noResend`: the wire sends it once and follows no redirect, and a
      // `3xx` from SAP's own endpoint is the caller's answer; every other
      // status keeps today's verdict. `admitNotModified`: a `304` is the
      // caller's answer too — under `noResend` it already is. Every resend
      // below reuses requestConfig, so it keeps the same admission.
      ...(options.noResend
        ? { noResend: true, validateStatus: admitsRedirects }
        : options.admitNotModified
          ? { validateStatus: admitsNotModified }
          : {}),
      // `noLog`: every line about this request, here and on the wire, is the
      // quiet one.
      ...(options.noLog ? { noLog: true } : {}),
      // `rawText`: only the caller's view changes (`toCallerView`, at the
      // door); every resend below reuses requestConfig.
      ...(options.rawText ? { rawText: true } : {}),
    };

    if (data !== undefined) {
      requestConfig.data = data;
    }

    // `noLog`: nothing before the answer; the one line is written once there
    // is a status to put on it (`quietLine`).
    if (!options.noLog) {
      this.logger?.debug(
        // The ids of the headers this attempt is sent with, the credential's
        // writing included — what SAP receives.
        tagged(
          connectionTag(requestConfig.headers),
          `Executing ${oneLine(normalizedMethod)} request to: ${oneLine(requestUrl)}`,
        ),
        {
          type: 'REQUEST_INFO',
          url: requestUrl,
          method: normalizedMethod,
        },
      );
    }

    try {
      const response = await this.sendObserved<T, D>(requestConfig, lease);

      // The answer outranks the logger's word on it: a logger that throws
      // must not take a received answer — one marked `sessionLost` above all,
      // whose session is already gone — from the caller.
      this.logQuietly(() => {
        if (options.noLog) {
          const quiet = quietLine(normalizedMethod, requestUrl, response);
          this.logger?.debug(
            tagged(connectionTag(requestConfig.headers), quiet.line),
            quiet.facts,
          );
          return;
        }
        const succeeded = tagged(
          connectionTag(requestConfig.headers),
          `Request succeeded with status ${response.status}`,
        );
        this.logger?.debug(succeeded, {
          type: 'REQUEST_SUCCESS',
          status: response.status,
          url: requestUrl,
          method: normalizedMethod,
        });
      });

      return response;
    } catch (error) {
      let survived: unknown;
      try {
        return await this.recoverOnWire<T, D>(
          error,
          requestConfig,
          requestHeaders,
          lease,
        );
      } catch (failure) {
        survived = failure;
      }
      return await this.answerCredentialFailure<T, D>(
        survived,
        requestConfig,
        requestHeaders,
        lease,
        renewal,
      );
    }
  }

  /**
   * One attempt: sent, and its response folded into the session.
   *
   * Only while the session the request was admitted to is still the current
   * one. Every attempt passes here — the first and each resend — and a resend
   * can follow an await long enough for the caller to disconnect and connect
   * again; sent then, it would carry the new session's cookie and token and
   * act inside a session the request was never admitted to.
   */
  private async sendObserved<T, D>(
    requestConfig: IAdtTransportRequest,
    lease: Pick<RequestLease, 'generation'>,
  ): Promise<IAdtWireResponse<T, D>> {
    if (!this.lifecycle.isCurrent(lease)) {
      throw sessionError(
        ADT_SESSION_ERROR.NOT_CONNECTED,
        'The session this request was admitted to is gone; nothing was sent',
      );
    }
    const response = await this.transport.send(requestConfig);
    const observed = this.observeResponse(
      response.headers as Record<string, unknown>,
      lease.generation,
      !isStatefulRequest(requestConfig),
      requestConfig.noLog === true,
      connectionTag(requestConfig.headers),
    );
    const answer = response as unknown as IAdtWireResponse<T, D>;
    // The answer itself says the session is gone: a field, on the one object
    // that answers this request, never a word.
    if (observed !== 'lost') return answer;
    const marked = {
      ...answer,
      sessionLost: ADT_SESSION_ERROR.SESSION_REPLACED,
    };
    carryExact(answer, marked);
    return marked;
  }

  /**
   * SAP's refusal of a stateless request whose answer showed the session
   * replaced, as the caller gets it: the refusal itself, marked `sessionLost`.
   * The wire's error is its own object, made for this attempt, so the mark is
   * set on it. One that cannot take it — frozen, sealed, or holding its own
   * fixed `sessionLost` — is answered by an object on top of it: every field of
   * the refusal read through to it, its class kept, the mark its own.
   */
  private markedLost(error: unknown): unknown {
    // A refusal is an object: `refusalOf` found its `response` on it.
    if (typeof error !== 'object' || error === null) return error;
    const mark: PropertyDescriptor = {
      value: ADT_SESSION_ERROR.SESSION_REPLACED,
      enumerable: true,
      configurable: true,
      writable: false,
    };
    if (Object.isExtensible(error)) {
      try {
        Object.defineProperty(error, 'sessionLost', mark);
        return error;
      } catch {
        // An own `sessionLost` that cannot be redefined: marked from above.
      }
    }
    return Object.create(error, { sessionLost: mark });
  }

  /**
   * One attempt's headers: the request's own, with what the credential writes
   * for THIS attempt on top.
   *
   * A fresh record every time, never the previous attempt's: a provider that
   * wrote `Authorization` and, once renewed, writes only cookies — or renames
   * its cookie — would otherwise send the stale value beside the new one. The
   * credential's cookies merge into the request's `Cookie` on the copy, so the
   * wire's session cookies in `base` survive and a stale credential cookie
   * does not.
   *
   * The credential owns authentication only. It outranks the caller's custom
   * headers, but not the wire's CSRF token nor the request's `Content-Type`
   * and `Accept`: those are put back from `base` whichever way the provider
   * spelled them — as the wire's own token fetch already does.
   */
  private async authorizedFrom(
    base: Record<string, string>,
  ): Promise<Record<string, string>> {
    const headers = { ...base };
    await this.credentialHeaders(headers);
    for (const name of OUTRANK_THE_CREDENTIAL) {
      const own = Object.keys(base).filter((key) => key.toLowerCase() === name);
      if (own.length === 0) continue;
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === name) delete headers[key];
      }
      for (const key of own) headers[key] = base[key];
    }
    return headers;
  }

  /**
   * The wire's own recovery from a failed attempt: the one fault it can cure
   * in the same session — a CSRF token SAP refused (a 403 "CSRF token
   * validation failed", or a 401 to a mutation holding no token yet) — and
   * the verdicts it must not hide.
   *
   * Runs before anything asks the credential: a stale CSRF token under Basic
   * must not become "the user or password was refused". What it cannot cure
   * it throws, and a credential failure among that — any other 401, a GET's
   * included — goes on to the provider. Nothing here resends a 401 as it is,
   * and nothing discards the session to retry in another.
   *
   * `requestHeaders` are the request's own, without the credential's: what
   * the recovery adds — a new token, the jar's cookies — goes there, and each
   * resend is authorized anew on top (`authorizedFrom`).
   */
  private async recoverOnWire<T, D>(
    error: unknown,
    requestConfig: IAdtTransportRequest,
    requestHeaders: Record<string, string>,
    lease: Pick<RequestLease, 'generation'>,
  ): Promise<IAdtWireResponse<T, D>> {
    const requestUrl = requestConfig.url;
    const normalizedMethod = requestConfig.method;
    // The ids of the attempt that failed, as sent.
    const tag = connectionTag(requestConfig.headers);
    // FENCE FIRST, before anything reads or writes shared state.
    //
    // Fencing observeResponse() alone was not enough, and the gap was wide:
    // everything below acts on this connection, not on the request. A late
    // 400 "session not found" would call raiseSessionLost() and tear down the
    // healthy session established since; a late 403 would write a fresh CSRF
    // token and RETRY — replaying a mutation from a dead session inside the
    // live one.
    //
    // A stale request gets its error back and nothing else happens.
    if (!this.lifecycle.isCurrent(lease)) {
      this.logQuietly(() => {
        if (requestConfig.noLog) {
          const fenced = quietLine(
            normalizedMethod,
            requestUrl,
            refusalOf(error) ?? undefined,
          );
          this.logger?.debug(tagged(tag, fenced.line), fenced.facts);
          return;
        }
        this.logger?.debug(
          tagged(
            tag,
            'A request from a previous session failed; its recovery is fenced',
          ),
        );
      });
      throw error;
    }

    const errorDetails: {
      type: string;
      message: string;
      url: string;
      method: string;
      status?: number;
      data?: string;
    } = {
      type: 'REQUEST_ERROR',
      // The failure's facts, never its text: a network error's names the host.
      message: tagged(tag, `Request failed: ${factWords(error)}`),
      url: requestUrl,
      method: normalizedMethod,
      status: refusalOf(error)?.status,
      data: undefined,
    };

    const refusal = refusalOf(error);
    // `noLog`: the failure's lines carry the method, the path without its
    // query, the integer status and the byte count — no preview, no words.
    const quiet = requestConfig.noLog
      ? quietLine(normalizedMethod, requestUrl, refusal ?? undefined)
      : null;
    // Written here, once, before anything below can end the request — a
    // session verdict included, which then reaches the caller as the error
    // (`sessionLost`, `SESSION_REPLACED`) and never as a line.
    if (quiet) {
      this.logQuietly(() => {
        if (refusal?.status === 404)
          this.logger?.debug(tagged(tag, quiet.line), quiet.facts);
        else this.logger?.error(tagged(tag, quiet.line), quiet.facts);
      });
    }
    if (refusal) {
      // The wire's body limit holds here too: over RFC and HTTP alike, none
      // without `logWire`, and at most `maxLoggedBodyChars`.
      errorDetails.data = dataPreview(
        refusal.data,
        this.transport.loggedBodyChars?.() ?? 200,
      );

      // Every wire's refusal, not only axios's. A response the connection
      // never observed is a session replacement it never noticed. A stateless
      // request's refusal that showed one is the caller's answer: no recovery
      // starts from it — no CSRF retry, no credential renewal.
      const observed = this.observeResponse(
        refusal.headers as Record<string, unknown> | undefined,
        lease.generation,
        !isStatefulRequest(requestConfig),
        requestConfig.noLog === true,
        tag,
      );
      if (observed === 'lost') throw this.markedLost(error);
    }

    this.throwIfSessionDead(error, lease, quiet !== null, tag);

    // Check if this is a network error (connection refused, timeout, DNS, etc.)
    // Don't retry for network errors - these indicate infrastructure/VPN issues
    const networkError = isNetworkError(error);

    if (networkError) {
      if (!quiet) {
        this.logQuietly(() =>
          this.logger?.error(
            tagged(
              tag,
              `Network error - cannot connect to SAP system: Request failed: ${factWords(error)}`,
            ),
            errorDetails,
          ),
        );
      }
      throw error;
    }

    // Log 404 as debug (common for existence checks), other errors as error
    if (quiet) {
      // Written above.
    } else if (errorDetails.status === 404) {
      this.logQuietly(() =>
        this.logger?.debug(errorDetails.message, errorDetails),
      );
    } else {
      this.logQuietly(() =>
        this.logger?.error(errorDetails.message, errorDetails),
      );
    }

    // No session is discarded and reopened on this instance to retry a
    // request: one instance is one session. A 401 on a mutation that holds a
    // CSRF token (a login form) is not cured here; it goes to the provider
    // like any other 401, and SAP's answer reaches the caller.

    // A CSRF complaint (403 "CSRF token validation failed", or a 401 to a
    // mutation that holds no token yet): a token earned in the SAME session —
    // the cookies are kept — and one resend.
    // `noResend`: the first failure is the caller's answer — an abapGit
    // handler's own 500 holding `CSRF token` would be resent after it ran.
    if (
      !requestConfig.noResend &&
      this.shouldRetryCsrf(error, normalizedMethod)
    ) {
      if (!quiet) {
        this.logger?.debug(
          tagged(
            tag,
            'CSRF token validation failed, fetching new token and retrying request',
          ),
          {
            url: requestUrl,
            method: normalizedMethod,
          },
        );
      }

      try {
        this.setCsrfToken(
          await this.fetchCsrfToken(requestUrl, lease, {
            ...flagsOf(requestConfig),
            tag,
          }),
        );
        const refreshedToken = this.getCsrfToken();
        if (refreshedToken) {
          requestHeaders['x-csrf-token'] = refreshedToken;
        }
        const refreshedCookies = this.getCookies();
        if (refreshedCookies) {
          requestHeaders.Cookie = refreshedCookies;
        }

        // Re-authorized: a provider may have renewed since the first attempt.
        requestConfig.headers = await this.authorizedFrom(requestHeaders);
        return await this.sendObserved<T, D>(requestConfig, lease);
      } catch (retryError) {
        // The session went away while the retry was out: nothing it met —
        // the provider's refusal included — is about this request's session.
        if (!this.lifecycle.isCurrent(lease)) {
          throw this.staleVerdict(retryError);
        }
        // The resend's refusal is observed like the first attempt's: a
        // replacement it shows is its own answer, not the first attempt's 403.
        const retryRefusal = refusalOf(retryError);
        if (retryRefusal) {
          const observed = this.observeResponse(
            retryRefusal.headers as Record<string, unknown> | undefined,
            lease.generation,
            !isStatefulRequest(requestConfig),
            requestConfig.noLog === true,
            // The resend's ids: its headers, re-authorized, as sent.
            connectionTag(requestConfig.headers),
          );
          if (observed === 'lost') throw this.markedLost(retryError);
        }
        this.throwIfSessionDead(
          retryError,
          lease,
          quiet !== null,
          connectionTag(requestConfig.headers),
        );
        // A session verdict outranks the error that started the retry: the
        // caller can retry a 403 itself, but it cannot discover that its lock
        // handle is dead from a 403. So does the credential's failure, which
        // the 403 would hide from the provider.
        if (this.outranksOriginal(retryError)) {
          throw retryError;
        }
        if (!quiet) {
          this.logQuietly(() =>
            this.logger?.debug(
              tagged(
                connectionTag(requestConfig.headers),
                `CSRF retry failed; rethrowing original error: ${factWords(retryError)}`,
              ),
            ),
          );
        }
        throw error;
      }
    }

    throw error;
  }

  /**
   * What reaches the provider: a failure the wire's recovery could not cure
   * and that is the credential's — a refused logon, or a 401 on the request.
   * Everything else is thrown as it is.
   *
   * Ok buys one more attempt on the same lease, re-authorized. After a refused
   * logon the wire has no token, so it logs on anew first — its token dropped
   * and earned again, nothing on RFC — and the new token and cookies go onto
   * the request. The logon and the resend share the request's one retry: a
   * credential failure in either is the verdict. As in `recoverOnWire`,
   * `requestHeaders` are the request's own, and the resend is authorized anew.
   */
  private async answerCredentialFailure<T, D>(
    failure: unknown,
    requestConfig: IAdtTransportRequest,
    requestHeaders: Record<string, string>,
    lease: Pick<RequestLease, 'generation'>,
    renewal: CredentialRenewal,
  ): Promise<IAdtWireResponse<T, D>> {
    // A session verdict is already the caller's answer — a stateless
    // request's refusal marked `sessionLost` above all: no provider is asked.
    if (this.isSessionVerdict(failure)) throw failure;
    // A resend inside the wire's recovery that met a dead session.
    this.throwIfSessionDead(
      failure,
      lease,
      requestConfig.noLog === true,
      connectionTag(requestConfig.headers),
    );
    // `noResend`: nothing to renew for, since nothing is resent — the refusal
    // is the caller's answer, and the provider is not asked.
    if (requestConfig.noResend) throw failure;
    const rejection = this.credentialRejection(failure);
    // A request from a previous session asks nobody anything: its recovery is
    // fenced, and so is the credential's.
    if (!rejection) throw failure;
    if (!this.lifecycle.isCurrent(lease)) throw this.staleVerdict(failure);

    await this.renewCredential(rejection, renewal).catch((error: unknown) => {
      throw this.staleOr(error, lease);
    });
    if (!this.lifecycle.isCurrent(lease)) throw this.staleVerdict(failure);

    try {
      if (rejection.at === 'logon') {
        this.transport.adoptCsrfToken(null);
        await this.ensureWireReady(lease, {
          ...flagsOf(requestConfig),
          tag: connectionTag(requestConfig.headers),
        });
        const token = this.transport.csrfToken();
        if (token && ['POST', 'PUT', 'DELETE'].includes(requestConfig.method)) {
          requestHeaders['x-csrf-token'] = token;
        }
        const cookies = this.transport.cookies();
        if (cookies) requestHeaders.Cookie = cookies;
      }
      requestConfig.headers = await this.authorizedFrom(requestHeaders);
      return await this.sendObserved<T, D>(requestConfig, lease);
    } catch (again) {
      // A verdict about the session outranks everything: it is already the
      // caller's answer.
      if (this.isSessionVerdict(again)) throw again;
      // The session the request was admitted to went away while the resend
      // was out: whatever came back is about a session this request no longer
      // holds, so it is not a credential verdict.
      if (!this.lifecycle.isCurrent(lease)) throw this.staleVerdict(again);
      // The resend's refusal is observed like the first attempt's: a session
      // SAP replaced in between is SESSION_REPLACED, not a bare status.
      const refusal = refusalOf(again);
      if (refusal) {
        const observed = this.observeResponse(
          refusal.headers as Record<string, unknown> | undefined,
          lease.generation,
          !isStatefulRequest(requestConfig),
          requestConfig.noLog === true,
          connectionTag(requestConfig.headers),
        );
        if (observed === 'lost') throw this.markedLost(again);
      }
      this.throwIfSessionDead(
        again,
        lease,
        requestConfig.noLog === true,
        connectionTag(requestConfig.headers),
      );
      const secondRejection = this.credentialRejection(again);
      if (!secondRejection) throw again;
      throw new AuthRefusedError(
        refusedAgain(secondRejection.at),
        secondRejection.at,
        secondRejection.error,
      );
    }
  }

  /**
   * The server telling us the session is gone, on any attempt — the first or
   * a resend — is the same verdict: SESSION_REPLACED, and the session is lost.
   *
   * Invisible to the identity comparison: the cookie, and therefore the
   * fingerprint, is unchanged. Only the state can see it, and it must say so
   * at once — otherwise a later unlockAll() finds a match and unlocks over a
   * dead session. A request from a previous session says nothing about the
   * current one, so its answer is not acted on.
   */
  private throwIfSessionDead(
    error: unknown,
    lease: Pick<RequestLease, 'generation'>,
    /** A `noLog` request's: the loss reaches the caller, no line. */
    quiet = false,
    /** The prefix of the request whose answer said so. */
    tag?: string,
  ): void {
    if (error instanceof WireSessionLostError) {
      this.throwWireSessionLost(error, lease, quiet, tag);
    }
    if (!this.isDeadSessionResponse(error)) return;
    if (!this.lifecycle.isCurrent(lease)) return;
    this.raiseSessionLost(
      'the server reports the session no longer exists',
      quiet,
      tag,
    );
    // No internal retry: a blind retry here is what produced further locks
    // in the field. The caller decides.
    throw sessionError(
      ADT_SESSION_ERROR.SESSION_REPLACED,
      'The SAP session no longer exists; any lock handle from it is dead',
    );
  }

  /**
   * The wire saying the session it carried has ended — over RFC, an RFC error
   * ended the stateful conversation — is the same verdict: SESSION_REPLACED,
   * the instance spent, the call's `rfc` kept on the error. Acted on by the
   * class of the mark, never by which wire raised it. Nothing opens a new
   * session: that is a new instance, the caller's to create. A mark from a
   * previous session says nothing about the current one and is not acted on.
   */
  private throwWireSessionLost(
    error: WireSessionLostError,
    lease: Pick<RequestLease, 'generation'>,
    quiet = false,
    tag?: string,
  ): void {
    if (!this.lifecycle.isCurrent(lease)) return;
    this.raiseSessionLost('the wire reports the session ended', quiet, tag);
    const verdict = sessionError(
      ADT_SESSION_ERROR.SESSION_REPLACED,
      "The RFC conversation that carried this connection's SAP session has ended; any lock held in it is gone. Create a new connection for a new session.",
    );
    throw error.rfc === undefined
      ? verdict
      : Object.assign(verdict, { rfc: error.rfc });
  }

  /**
   * What a request whose lease went stale gets: a session verdict as it is,
   * anything else — the wire's error, the provider's refusal — replaced by
   * NOT_CONNECTED, because it is about a session the request no longer holds.
   */
  private staleVerdict(error: unknown): unknown {
    if (this.isSessionVerdict(error)) return error;
    return sessionError(
      ADT_SESSION_ERROR.NOT_CONNECTED,
      'The session this request was admitted to is gone',
    );
  }

  /** `error` as it is while the lease is current; its stale verdict once not. */
  private staleOr(
    error: unknown,
    lease: Pick<RequestLease, 'generation'>,
  ): unknown {
    return this.lifecycle.isCurrent(lease) ? error : this.staleVerdict(error);
  }

  /**
   * The provider's answer to a refusal, within the request's one retry.
   *
   * Returns when it renewed. Its Oops is thrown in its own words, the wire's
   * error as the cause — or, when the provider threw instead of answering,
   * that throw. A refusal after the retry was spent is the verdict, and the
   * provider is not asked again — asking would invite a second renewal.
   */
  private async renewCredential(
    rejection: IAuthRejection,
    renewal: CredentialRenewal,
  ): Promise<void> {
    if (renewal.spent) {
      throw new AuthRefusedError(
        refusedAgain(rejection.at),
        rejection.at,
        rejection.error,
      );
    }
    renewal.spent = true;
    const answer = await this.credentialRejected(rejection);
    if (!answer.outcome.ok) {
      throw new AuthRefusedError(
        answer.outcome.refusal,
        rejection.at,
        'thrown' in answer ? answer.thrown : rejection.error,
      );
    }
  }

  /**
   * Whether a failure is the credential's to answer, and how to tell the
   * provider: a wire's refused logon, with its raw error, or a 401 on the
   * request. A 403 and every other status are not — the credential got in,
   * and what it may do is not something renewing it changes.
   */
  private credentialRejection(error: unknown): IAuthRejection | null {
    // The provider reads the wire's error as it arrived (`asArrived`): the
    // HTTP client's own rejection, not the copy a consumer is handed.
    if (error instanceof WireLogonError) {
      return {
        at: 'logon',
        status: error.status,
        error: asArrived(error.cause),
      };
    }
    if (refusalOf(error)?.status === 401) {
      return { at: 'request', status: 401, error: asArrived(error) };
    }
    return null;
  }

  /**
   * Whether a failure of the wire's retry says more than the error that
   * started it. A session verdict does, and so does the credential's: a
   * provider's refusal, a refused logon, a 401 — the original 403 would hide
   * exactly what the caller or the provider has to answer.
   */
  private outranksOriginal(retryError: unknown): boolean {
    return (
      this.isSessionVerdict(retryError) ||
      retryError instanceof AuthRefusedError ||
      this.credentialRejection(retryError) !== null
    );
  }

  /**
   * The token fetch before a mutation. Its failures are swallowed as they
   * always were — the CSRF recovery handles a missing token — except the
   * credential's: the provider's refusal ends the request before anything is
   * sent, and a refused logon goes to the provider, whose Ok buys one more
   * fetch within the request's one retry — unless the session the request
   * was admitted to is gone by then, when nothing more is sent.
   */
  private async readyWireUpfront(
    renewal: CredentialRenewal,
    lease: Pick<RequestLease, 'generation'>,
    /**
     * The request's flags. `noResend`: the fetch goes once, and its failure —
     * a refused logon included, the provider not asked — is the request's
     * answer: the request is not sent. `noLog`: no line of the fetch's own.
     */
    flags: ExchangeFlags = {},
  ): Promise<void> {
    for (;;) {
      try {
        await this.ensureWireReady(lease, flags);
        return;
      } catch (error) {
        // The session the request was admitted to is gone: nothing more of it
        // is sent, the provider is not asked, and what the caller gets is the
        // session verdict — never the wire's error, nor the provider's, about
        // a session it no longer holds.
        if (!this.lifecycle.isCurrent(lease)) throw this.staleVerdict(error);
        if (error instanceof AuthRefusedError) throw error;
        // `noResend`: the fetch's failure is the answer. A refused logon goes
        // as SAP's refusal it wraps — its status and body on top, as any
        // refusal's — since no provider is asked to act on the mark.
        if (flags.noResend) {
          throw error instanceof WireLogonError && refusalOf(error.cause)
            ? // A copy, made as every failure that leaves is: SAP's answer and
              // the facts, nothing of the request a custom wire put beside it.
              failureCopy(error.cause)
            : error;
        }
        if (!(error instanceof WireLogonError)) {
          if (!flags.noLog) {
            this.logger?.debug(
              tagged(
                flags.tag,
                `Could not fetch CSRF token upfront, will retry on error: ${factWords(error)}`,
              ),
            );
          }
          return;
        }
        const rejection = this.credentialRejection(error) as IAuthRejection;
        await this.renewCredential(rejection, renewal).catch(
          (refused: unknown) => {
            throw this.staleOr(refused, lease);
          },
        );
        if (!this.lifecycle.isCurrent(lease)) {
          throw sessionError(
            ADT_SESSION_ERROR.NOT_CONNECTED,
            'The session this request was admitted to is gone; nothing was sent',
          );
        }
      }
    }
  }

  /**
   * Ask the wire to establish itself, and hand back what it earned.
   *
   * The exchange itself is the transport's — it is the HTTP wire that has a
   * token to earn and an endpoint to earn it from, and the RFC wire that has
   * neither. What stays here is the part that is about the SESSION rather than
   * the wire: fencing the answer by generation, and letting the identity policy
   * read what it means.
   */
  protected async fetchCsrfToken(
    _url: string,
    /**
     * The request's lease: fences what is sent and the response effects.
     * A plain session generation — what this parameter took before 10.0.1,
     * and what a subclass may still pass — keeps its 10.0.0 meaning: it fences
     * what the connection does with the answer (the identity policy), not the
     * wire's own ingest of it, and never stops the request being sent.
     * Omitted during connect(), which has no lease.
     */
    fence?: number | Pick<RequestLease, 'generation'>,
    /** The flags of the request the token is fetched for, and its prefix. */
    flags: ExchangeFlags = {},
  ): Promise<string> {
    // Dropped first, because this is only ever reached to REPLACE one: the
    // establishment is idempotent and would hand back the very token the
    // caller has just been told is stale.
    this.transport.adoptCsrfToken(null);
    await this.transport.establish({
      ...(typeof fence === 'number'
        ? this.leasedContext(undefined, fence, flags)
        : this.leasedContext(fence, undefined, flags)),
    });

    const token = this.transport.csrfToken();
    if (!token) throw new Error(CSRF_ERROR_MESSAGES.NOT_IN_HEADERS);
    return token;
  }
  protected getCsrfToken(): string | null {
    return this.transport.csrfToken();
  }

  /**
   * Set CSRF token (protected for use by subclasses)
   */
  protected setCsrfToken(token: string | null): void {
    // A credential that did the exchange itself hands the token to the wire
    // that will present it.
    this.transport.adoptCsrfToken(token);
  }

  /**
   * Get cookies (protected for use by subclasses)
   */
  protected getCookies(): string | null {
    return this.transport.cookies();
  }

  /**
   * Seed the wire with cookies the caller already holds — a SAML session, which
   * IS the credential rather than something a logon call earns.
   *
   * Handed over as a response would deliver them, because the wire owns the jar
   * and how it stores them is its business, not this class's.
   */
  protected setInitialCookies(cookies: string): void {
    this.transport.ingest({
      'set-cookie': cookies.split(';').map((entry) => entry.trim()),
    });
  }

  /**
   * Make sure the wire is ready to carry a mutation.
   *
   * What ready MEANS is the wire's: HTTP holds a CSRF token and returns at once
   * when it already has one; an RFC conversation has nothing to earn and does
   * nothing. Demanding a token back was an HTTP assumption, and over RFC it
   * raised `No CSRF token in response headers` before every write — swallowed
   * by the caller, but logged as an error and repeated on the next one.
   */
  private async ensureWireReady(
    /** The request's lease: fences what is sent and the response effects. */
    lease: Pick<RequestLease, 'generation'>,
    /** The flags of the request the wire is made ready for, and its prefix. */
    flags: ExchangeFlags = {},
  ): Promise<void> {
    await this.transport.establish(this.leasedContext(lease, undefined, flags));
  }

  /**
   * The context for a token exchange a request makes on its own behalf — its
   * wire's upfront fetch, a CSRF recovery, the fetch after a refused logon.
   *
   * With a lease, nothing is sent once the session the request was admitted
   * to is gone. The check is made in `authorize`, AFTER the provider has
   * written: that is the last await before the wire sends, and a provider may
   * take long enough for the caller to disconnect and connect again — sent
   * then, the request would carry the new session's cookies. The throw is a
   * session verdict, so the exchange stops at once.
   *
   * Without one — connect()'s own establishment, which is making the session
   * rather than working in it — nothing is fenced. `generation` alone fences
   * what the connection does with an answer, and nothing else: the request is
   * sent, and the wire still folds the answer into its jar.
   */
  private leasedContext(
    lease?: Pick<RequestLease, 'generation'>,
    generation: number | undefined = lease?.generation,
    /** The flags of the request the exchange is made for, and its prefix. */
    flags: ExchangeFlags = {},
  ): IAdtSessionContext {
    const quiet = flags.noLog === true;
    return {
      ...(flags.noResend ? { noResend: true } : {}),
      ...(quiet ? { noLog: true } : {}),
      ...(flags.rawText ? { rawText: true } : {}),
      authorize: async (headers) => {
        await this.credentialHeaders(headers);
        if (lease && !this.lifecycle.isCurrent(lease)) {
          throw sessionError(
            ADT_SESSION_ERROR.NOT_CONNECTED,
            'The session this request was admitted to is gone; nothing was sent',
          );
        }
      },
      logon: (target) => this.logon(target),
      extraHeaders: { 'sap-adt-connection-id': this.sessionId ?? '' },
      // An answer that arrives after the lease went stale belongs to a session
      // that is gone. Refused with the session verdict, which every wire hands
      // up BEFORE folding an answer in — so its cookies and token never reach
      // the jar of the session that replaced it — and which ends the exchange.
      observe: (headers) => {
        if (lease && !this.lifecycle.isCurrent(lease)) {
          throw sessionError(
            ADT_SESSION_ERROR.NOT_CONNECTED,
            'The session this request was admitted to is gone; its answer was not taken',
          );
        }
        this.observeResponse(
          headers as Record<string, unknown>,
          generation,
          false,
          quiet,
          flags.tag,
        );
      },
    };
  }

  /**
   * Clear SAP-side session state when SAP rejects the cached CSRF token + session
   * cookies (HTTP 401 on a mutation while a cached token exists). This forces the
   * next request path to fetch a fresh token and a fresh SAP_SESSIONID cookie.
   *
   * Distinct from disconnect(): this leaves the axios instance and interceptors
   * in place, and tells the server nothing — it is a request-level repair, not a
   * teardown.
   */
  private invalidateSession(): void {
    this.setCsrfToken(null);
    // The wire's state described THAT session: the cookies, the fingerprint
    // taken from them, and the application server it lived on. Sending the
    // server name again would pin the next connect — preflight included — to a
    // server whose session is gone.
    this.transport.forgetSession();
    // Everything else that described THAT session. The application server named
    // And the tracked identity, because WE discarded the session. Without this
    // the cookie that arrives next reads as a foreign replacement — and since a
    // replacement is now always fatal, our own deliberate re-authentication
    // would tear the connection down. The distinction that matters is not
    // "was a lock held" but "did we cause this": what we discarded on purpose
    // is not a session taken from under us.
    this.lifecycle.forgetIdentity();
  }

  private shouldRetryCsrf(error: unknown, method?: string): boolean {
    // Asked through its module: the order it is asked in is observable.
    return csrfRetry.shouldRetryCsrf(
      error,
      method,
      // Read only where the predicate always read it.
      () => this.transport.csrfToken(),
    );
  }
}

export { AbstractAbapConnection };
