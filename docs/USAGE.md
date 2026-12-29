# Usage Guide

**Version:** see [CHANGELOG.md](../CHANGELOG.md)  

## Table of Contents

- [Quick Start](#quick-start)
- [Authentication Types](#authentication-types)
- [Making ADT Requests](#making-adt-requests)
- [Session Management](#session-management)
- [Advanced Features](#advanced-features)
- [API Reference](#api-reference)

## Quick Start

### Basic Usage

```typescript
import {
  AdtOnPremConnector,
  OnPremHttpTransport,
} from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
import { SapConfig } from '@mcp-abap-adt/connection';

const config: SapConfig = {
  url: 'https://your-sap-server.com',
  authType: 'basic',
  username: 'your-username',
  password: 'your-password',
  client: '100',
};

// Logger is optional - if not provided, no logging output
const logger = {
  info: (msg: string, meta?: any) => console.log(msg, meta),
  error: (msg: string, meta?: any) => console.error(msg, meta),
  warn: (msg: string, meta?: any) => console.warn(msg, meta),
  debug: (msg: string, meta?: any) => console.debug(msg, meta),
};

// Three things, all stated by you and none of them detected: which system
// (the class), which credential (the object), which wire (the transport, which
// has no default — you build it and hand it over).
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger, // optional; omit or pass null for no logging
);

// Establish the session. This is REQUIRED: a request on a connection that was
// never connected is refused with ADT_NOT_CONNECTED, and connect() rejects if
// the session cannot be established — it never resolves over a broken one.
await connection.connect();

const response = await connection.makeAdtRequest({
  method: 'GET',
  url: '/sap/bc/adt/repository/nodestructure',
  timeout: 0,
});

console.log(response.data);
```

Tearing the session down is `disconnect()`, but it is not on the
`IAbapConnection` type a connector satisfies — see
[Session Lifecycle](#session-lifecycle) for where it lives and how to reach it.

## Which system, and how you authenticate

Two independent choices, and they must stay independent. The connector says
which SYSTEM you are dialling; the auth provider says how you prove who you
are. A communication user against ABAP Cloud and a bearer token against an
on-prem system are both ordinary, and a design where the credential picked the
system's session mechanism got one of them wrong whichever way it guessed.

Nothing is detected. `/sap/bc/adt/core/http/sessions` answers on on-prem too,
so its answer says nothing about which system this is.

### Basic Authentication (On-Premise)

For on-premise SAP systems using basic authentication:

```typescript
import {
  AdtOnPremConnector,
  OnPremHttpTransport,
} from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';

const config = {
  url: 'https://sap-server.local:8000',
  authType: 'basic' as const,
  username: 'developer',
  password: 'SecurePass123',
  client: '100',
};

const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username, config.password),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await connection.connect();   // required: nothing is established implicitly
```

### JWT Authentication (Cloud/BTP)

For SAP BTP ABAP Environment. Token refresh belongs to
`@mcp-abap-adt/auth-broker`; this package only carries the token:

```typescript
import {
  AdtCloudConnector,
  CloudHttpTransport,
} from '@mcp-abap-adt/connection';
import { TokenAuthProvider } from '@mcp-abap-adt/auth-providers';

const config = {
  url: 'https://tenant.abap.cloud',
  authType: 'jwt' as const,
  client: '100', // Optional for cloud
};

// `.fixed` is a token with no renewal behind it. `TokenAuthProvider.from` takes
// an ITokenRefresher — from @mcp-abap-adt/auth-broker or your own — and renews
// when the system refuses the token.
const connection = new AdtCloudConnector(
  config,
  TokenAuthProvider.fixed('eyJhbGciOiJSUzI1NiIs...'),
  new CloudHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await connection.connect();   // required: nothing is established implicitly

// Note: Token refresh is handled by @mcp-abap-adt/auth-broker package
// Connection package only handles HTTP communication
const response = await connection.makeAdtRequest({
  method: 'GET',
  url: '/sap/bc/adt/repository/nodestructure',
  timeout: 0,
});
```

## Building a connection: `createConnection`

The recommended way to build a connection. State the system and the wire, and
the factory picks the connector and the transport. Nothing is inferred:

| `system` | `transport` | builds |
|---|---|---|
| `cloud` | `http` | `AdtCloudConnector` over `CloudHttpTransport` |
| `onprem` | `http` | `AdtOnPremConnector` over `OnPremHttpTransport` |
| `onprem` | `legacy-http` | `AdtOnPremConnector` over `LegacyOnPremHttpTransport` (BASIS 7.40) |
| `onprem` | `rfc` | `AdtOnPremConnector` over `RfcTransport(rfcConversationFrom(rfcConfig))` |

Any other combination does not compile, and one built past the types is
refused at construction with a `TypeError`. Each wire takes its own config
shape: the HTTP wires a `SapHttpConfig` (its `url`), RFC a `SapRfcConfig` (its
stated address, `client` and `language`, no URL). `client` and `baseUrl` (the
config's `url`) reach the HTTP wires from `config`. `agentOptions`,
`httpClient` and `http` (HTTP: `{ logWire?, maxLoggedBodyChars? }`, the
refusal preview — see "`HttpTransport` / `RfcTransport`"), `rfc`, `wireLogger`, `logger` and `sessionId` are passed through exactly as
you give them; whatever you leave out takes the constructors' own defaults.

**A new instance on every call.** One instance is one SAP session. After its
`disconnect()` it is spent, and the next session is the next
`createConnection(...)`. The constructors still work for anything the
factory does not name.

### An instance on an existing session: `session` and `sessionCookies()`

`sessionCookies()` returns the cookies of the instance's SAP session as one
`Cookie`-header string: `SAP_SESSIONID_*`, `sap-usercontext`, `sap-contextid`
when a stateful request opened a context, and whatever else the server set to
keep the session where it lives — everything the wire holds but `sap-XSRF_*`,
which belongs to the CSRF token and is earned again. It is `null` before a
session, after the session ended, and over RFC. The string acts as the user
for as long as the session lives: keep it as a secret. The package never logs
it.

Hand it back as `session` to build an instance on that session instead of a
new one (HTTP wires only — over RFC, whose session is a conversation, it is
refused at construction; an empty string is refused too):

```typescript
const resumed = createConnection({
  system: 'onprem',
  transport: 'http',
  config,
  credential: new BasicAuthProvider(config.username, config.password),
  session: keptCookies, // what an earlier instance's sessionCookies() returned
});
await resumed.connect();
```

What `connect()` does then:

1. It prepares the credential as always, and **logs on nowhere**.
2. It makes **one request in that session, without the credential**: the CSRF
   fetch (`GET /sap/bc/adt/core/discovery` with `x-csrf-token: fetch`, the
   fallback `/sap/bc/adt/discovery` on a `404` or `501`; on cloud with
   `x-sap-security-session: use`, and no preflight), following no redirect.
   Without the credential,
   because a credential on that request would open a NEW session when the old
   one is gone (measured: a dead session cookie with a good password gets a new
   `SAP_SESSIONID`).
3. **Alive** — a CSRF token, and the `SAP_SESSIONID` that was handed over,
   unchanged: the session is this instance's. A stateful request reaches the
   ABAP context `sap-contextid` names (an `UNLOCK` lands in the old context);
   later requests carry the credential as usual; a session lost later is
   reported as for any instance (`ADT_SESSION_REPLACED`, or `sessionLost` on a
   stateless answer); `disconnect()` logs it
   off as for any instance.
4. **Gone** — a `401`, a redirect (a `3xx` is not the session answering; it is
   not followed, so its target is never asked and nothing it sets is taken), or
   any answer that is not the session's (another `SAP_SESSIONID`, none, no
   token): `connect()` rejects with SAP's answer as it is (`error.response`,
   with the status and headers SAP gave). Nothing was opened, so nothing is logged off, and the
   instance is spent.

The credential's logon moment (`establish`, which brings TLS material) is
offered only after the session answered, so it never rides on that request.

**Logging a kept session off without `connect()`** (since 17.1.0). An instance
built with `session` may be disconnected without ever connecting — for a
leftover session of a process that is gone:

```typescript
const leftover = createConnection({
  system: 'onprem',
  transport: 'http',
  config,
  credential: new BasicAuthProvider(config.username, config.password),
  session: keptCookies,
});
await leftover.disconnect();   // the logoff has left; no connect() needed
await leftover.flushGoodbye(); // only if you need SAP's answer too
```

`disconnect()` then sends **the logoff and nothing else**: the ICF logoff
(`/sap/public/bc/icf/logoff`, on cloud too — measured to end a cloud security
session) with the handed cookies, without `sap-contextid`, without the
credential and with no CSRF fetch or other request before it; the credential's
`prepare()` is never called. It resolves when the logoff is written, as always,
and `flushGoodbye()` waits for SAP's answer. A string that names no
`SAP_SESSIONID` sends nothing. The instance is spent either way: a second
`disconnect()` rejects, and so does a `connect()` after it. An instance built
without `session` sends nothing at a `disconnect()` before `connect()`, as
before. Whether the session was still alive is SAP's to know; the logoff's
answer is not read.

Wrapping the connection with your own HTTP request logging stays with the
consumer. That is a policy of yours, typically read from your environment, not
a property of the wire. The factory passes `wireLogger` to the transport,
which is the wire's own logging.

## Making ADT Requests

All requests are made using the `makeAdtRequest()` method. CSRF token handling
is automatic; **the connection is not** — the examples below assume
`await connection.connect()` has already succeeded, and without it every one of
them is refused with `ADT_NOT_CONNECTED`.

### GET Request

```typescript
// The answer's `data` is `unknown`: read the XML body after checking it is text.
const packages = await connection.makeAdtRequest({
  method: 'GET',
  url: '/sap/bc/adt/repository/nodestructure',
  params: {
    parent_name: 'DEVC/K',
    parent_type: 'DEVC/K',
    withShortDescriptions: 'true',
  },
  timeout: 0,
});
if (typeof packages.data !== 'string') throw new Error('expected an XML body');
const xml = packages.data;
```

### POST Request (Create Object)

```typescript
const classXml = `<?xml version="1.0" encoding="UTF-8"?>
<class:abapClass xmlns:class="http://www.sap.com/adt/oo/classes" 
                 class:name="ZCL_MY_CLASS">
  <class:description>My Test Class</class:description>
</class:abapClass>`;

const response = await connection.makeAdtRequest({
  method: 'POST',
  url: '/sap/bc/adt/oo/classes',
  headers: { 'Content-Type': 'application/xml' },
  data: classXml,
  params: { package: 'ZTEST' },
  timeout: 0,
});
```

### PUT Request (Update Object)

```typescript
const classSourceCode = 'CLASS zcl_my_class DEFINITION ...';
const lockToken = 'the handle the lock call returned';
await connection.makeAdtRequest({
  method: 'PUT',
  url: '/sap/bc/adt/oo/classes/zcl_my_class/source/main',
  headers: { 'Content-Type': 'text/plain' },
  data: classSourceCode,      // the new source, as a string
  params: { lockHandle: lockToken },  // from the lock you took first
  timeout: 0,
});
```

### DELETE Request

```typescript
await connection.makeAdtRequest({
  method: 'DELETE',
  url: '/sap/bc/adt/oo/classes/zcl_my_class',
  params: { deleteOption: 'deleteAndLocalVersions' },
  timeout: 0,
});
```

## Session Management

### Stateless Mode (Default)

By default, connections are stateless - each request gets fresh cookies and CSRF tokens:

```typescript
import { AdtOnPremConnector, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await connection.connect();

// Each request is independent
await connection.makeAdtRequest({ method: 'GET', url: '/sap/bc/adt/discovery' , timeout: 0 });
```

### Stateful Mode (HTTP Context)

Use stateful mode for LOCK and UNLOCK, then stateless mode for GET and PUT
between them. Since 9.3.1, stateless HTTP requests omit `sap-contextid` while
retaining authentication cookies and the CSRF token. This prevents package
writes from running in the lock context and failing with PAK/058 or an invalid
lock handle. See [HTTP context isolation](./STATEFUL_SESSION_GUIDE.md#http-context-isolation-931).

```typescript
import { AdtOnPremConnector, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await connection.connect();

// Enable the stateful HTTP context (session header and context cookie)
connection.setSessionType('stateful');

// Following requests use the stateful context until the mode is changed
await connection.makeAdtRequest({ method: 'GET', url: '/sap/bc/adt/discovery' , timeout: 0 });

// Check session mode
console.log(connection.getSessionMode()); // 'stateful'

// Get session ID (auto-generated UUID)
console.log(connection.getSessionId()); // e.g., '7f3a8b2c-...'

// Switch back to stateless
connection.setSessionType('stateless');
```

**Note:** Session state persistence is handled by `@mcp-abap-adt/auth-broker` package. The connection package only manages session headers (cookies, CSRF tokens) for HTTP communication.

## Session Lifecycle

The connection owns its session, and that ownership is explicit rather than
implied. Four things follow from it.

> **Availability.** `connect()` is on the shared `IAbapConnection` contract and
> works on every connection. The rest of this section is on the contract too, but
> as a **capability atom** in `@mcp-abap-adt/interfaces-adt-connection` rather than as methods on
> `IAbapConnection`: `ISessionLifecycleAware` — `disconnect()`, `isConnected()`,
> `getSessionIdentity()`.
>
> The split is the point. `IAbapConnection` is the minimum any consumer of ADT
> can honour — a caller that only issues requests should not have to implement a
> teardown it never performs. Both connectors implement the atom, over either
> wire: an RFC conversation has the whole lifecycle, and what it has none of is a
> session RESOURCE to open and close by address, which is an empty mechanism
> rather than an absent lifecycle.
>
> So ask for the atom you need, not for a concrete class:
>
> ```typescript
> function tearDownAfter(conn: IAbapConnection & ISessionLifecycleAware) { /* ... */ }
> ```
>
> **How you satisfy that parameter decides whether you get a compile-time
> guarantee, and there is only one way that does.**
>
> Construct a connector and the compiler knows it implements the atom, whichever
> wire you gave it:
>
> ```typescript
> const conn = new AdtOnPremConnector(config, provider, new OnPremHttpTransport(() => ({}), logger, { client: config.client, baseUrl: config.url }), logger);
> tearDownAfter(conn);   // ✅ checked
>
> const overRfc = new AdtOnPremConnector(
>   rfcConfig, // a SapRfcConfig: its stated address, client and language
>   provider,
>   new RfcTransport(rfcConversationFrom(rfcConfig), logger),
>   logger,
> );
> tearDownAfter(overRfc); // ✅ also checked — same class, different wire
> ```
>
> What does NOT give you that is a bare `IAbapConnection` handed to you by
> somebody else: the type carries no evidence either way, and the compiler
> rejects it. Asserting past that — `conn as IAbapConnection &
> ISessionLifecycleAware` — silences the error whether or not the object has the
> methods. An assertion is not a check; it is a promise you make to the compiler
> on your own authority.
>
> When you only have an `IAbapConnection` — from a caller, or from a registry —
> narrow it at runtime with a predicate:
>
> ```typescript
> function ownsItsSession(
>   conn: IAbapConnection,
> ): conn is IAbapConnection & ISessionLifecycleAware {
>   const candidate = conn as Partial<ISessionLifecycleAware>;
>   // EVERY method of the atom. A predicate narrows to the whole interface, so
>   // checking one and promising three puts the failure back where this check
>   // was meant to remove it — inside the branch that looked safe.
>   return (
>     typeof candidate.disconnect === 'function' &&
>     typeof candidate.isConnected === 'function' &&
>     typeof candidate.getSessionIdentity === 'function'
>   );
> }
>
> if (ownsItsSession(conn)) {
>   tearDownAfter(conn);       // narrowed by evidence, not by assertion
> } else {
>   // No HTTP session here. On RFC that is expected, not a failure.
> }
> ```
>
> That is a real check, and two things about it are load-bearing. The predicate
> covers the atom in full — a partial implementation must fail it, not pass it and
> break later. And the `else` branch is the honest part: a transport without the
> capability needs a different plan, not a cast.
>
> `ISessionLifecycleAware` takes the same treatment, over all three of
> `disconnect`, `isConnected` and `getSessionIdentity`.

### connect() is required, and it tells the truth

```typescript
import { AdtOnPremConnector, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';

const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);

await connection.connect();          // establishes the session, or rejects
connection.isConnected();            // true only while a usable session exists
connection.getSessionIdentity();     // which SAP session, or null
```

A resolved `connect()` means a usable session exists — there is no third
outcome. A request before it, or after a teardown, is refused with
`ADT_NOT_CONNECTED` and never reaches the server.

`connect()` is idempotent and safe to call concurrently: callers share one
establishment rather than opening a session each.

Match on the code rather than the message, so a rename is a compile error on your
side instead of a condition that silently stops matching. The codes live in
`@mcp-abap-adt/interfaces-adt-connection` — import them from there, not from this package:

```typescript
import {
  ADT_SESSION_ERROR,
  type IAbapConnectionError,
} from '@mcp-abap-adt/interfaces-adt-connection';

// A caught value comes from outside the type system: your own check narrows it.
function isConnectionError(
  value: unknown,
): value is Error & IAbapConnectionError {
  return value instanceof Error;
}

const options = {
  method: 'GET',
  url: '/sap/bc/adt/repository/nodestructure',
  timeout: 0,
};

try {
  const response = await connection.makeAdtRequest(options);
  if (response.sessionLost === ADT_SESSION_ERROR.SESSION_REPLACED) {
    // A stateless request: SAP's answer is valid and here, and the SAP session
    // is gone with it (since 23.0.0). The instance is spent: the next request
    // needs a new connection.
  }
} catch (error) {
  // Narrow the caught value with your own check, then read it by
  // IAbapConnectionError — never by its message.
  if (isConnectionError(error)) {
    if (error.code === ADT_SESSION_ERROR.SESSION_REPLACED) {
      // A stateful request (LOCK, UNLOCK): the session was replaced. Anything
      // locked over the old one is orphaned: re-connect, then re-acquire.
    } else if (error.sessionLost === ADT_SESSION_ERROR.SESSION_REPLACED) {
      // A stateless request refused by SAP, its refusal as it came, and the
      // session gone with it.
    }
  }
}
```

`AdtSessionErrorCode` comes from the same place, as does the capability interface
this connection implements — `ISessionLifecycleAware`. Depend on the atom rather
than on a concrete class where you can: an `IAbapConnection` may come from
somewhere that implements only the minimum, so the atom you require is also the
documentation of what your code actually needs.

### disconnect() resolves once the logoff is written

```typescript
await connection.disconnect();   // the logoff has left
await connection.flushGoodbye(); // only if you need SAP's answer too; no bound
// await connection.flushGoodbye(5000); // a bound of your own, if you need one
```

It never throws, except on a second call (below). **It resolves once the logoff is written** — its bytes handed
to the socket; over RFC, once the close call has returned — **not when SAP
answers it**, and it does not wait for requests in flight or anything you hold.
Deciding when to disconnect is yours, and so is preparing for it.

Why the write and not the answer (measured on an on-premise system, 2026-10-12): with a long
request still running in the same stateful ABAP session, SAP queues the logoff
behind it and answers only afterwards — about 96 s in one run, nothing in six
minutes in another — yet once the logoff has arrived the ENQUEUE locks go
with it, even if the client is killed while the answer is pending. A
connection dropped *without* a logoff keeps its locks. Checked against 16.0.0
on an on-premise system on 2026-10-13: LOCK, a long where-used in the same stateful session,
`await disconnect()`, and the process exiting at once — the lock was still
held 1 s later and free ~70 s after the exit, long before the 30-minute idle
timeout: ICM ran the queued logoff after the connection had closed. So a
process about to exit awaits `disconnect()`; one that needs the server's
answer awaits `flushGoodbye()` as well — without an argument it waits as long
as SAP takes and sets no timer; `flushGoodbye(ms)` bounds the wait.

Nothing bounds the write with a timer: a server that never takes the bytes
holds `disconnect()` until the socket fails, and that failure is logged, not
thrown. "Written" means handed to the operating system, on a connection of
the logoff's own.

**Call it once per instance.** A second call, while the first is still
writing or after it, rejects with `ADT_SESSION_ERROR.NOT_CONNECTED`; the
first call is unaffected. A `connect()` that failed after the server opened
a session logs it off and rejects only after that logoff is written, so the
`disconnect()` in your `finally` is the first one of that life. Over RFC the
close waits for a call still running on its conversation (sap-rfc-lite
serialises them), so there it resolves after that call.

Requests already in flight run to completion untouched; nothing is aborted. What
the connection guarantees is that their results can no longer reach it: a
response arriving after the teardown is fenced, so it cannot write its cookies
over a session established since, and cannot be mistaken for a replacement.

An earlier version waited for in-flight requests before clearing anything. That
turned out to be unbounded — a request whose caller chose no timeout could hold a
teardown open forever, and since lifecycle transitions are serialized, every
later `connect()` queued behind it.

**The logoff releases the locks** — once it has arrived, whether or not you
wait for the answer (measured on an on-premise system). Still unlock what you locked first:
the logoff is the backstop, not the way to finish your work.

### When the logoff is sent

1. `disconnect()` sends it iff the connection holds a live `SAP_SESSIONID_*` —
   received, not deleted by a past `expires` / `Max-Age=0`. After a successful
   `connect()` over `http` (on-premise or cloud) it does: such a connect
   requires one. Over `legacy-http` a `connect()` succeeds on a system that
   names no session, and then there is no `SAP_SESSIONID_*` and nothing is
   sent. With only `sap-XSRF_*` nothing is sent either.
2. A failed `connect()` sends it itself only when both hold: the whole
   `connect()` failed (both `/sap/bc/adt/core/discovery` and the fallback
   `/sap/bc/adt/discovery`), and a live `SAP_SESSIONID_*` was received during
   it (a 403/404 after a successful logon carries one: measured on-premise,
   `CL_HTTP_SERVER_NET->send_response` sets it whatever the status).
   `connect()` then rejects after the logoff is written. A 401 means no
   session: nothing.

   **A failed `connect()` spends the instance whenever it received a session
   cookie** — the wire reports a non-empty `SAP_SESSIONID_*` (over RFC, an
   open conversation) — even when no logoff was sent: a custom wire's
   `close()` may send none, and a logoff that fails is only logged. A failed
   `connect()` that received none leaves the instance usable, and may be
   retried.
3. A successful `connect()` (200) sends no logoff; the session lives until
   `disconnect()`.
   An instance built on a kept session (`session`) and never connected sends
   it at `disconnect()` with the handed cookies when they name a
   `SAP_SESSIONID_*` (see "Logging a kept session off without `connect()`").
4. Where it goes: on-premise, the platform's ICF logoff
   (`/sap/public/bc/icf/logoff`). On cloud, the logoff resource the session
   document links to; when it links none, or an `http` one on a system reached
   over `https`, the same ICF logoff, sent exactly as on-premise. No redirect
   is followed. Nothing is left to the server's timeout while a live
   `SAP_SESSIONID_*` is held.

The logoff never carries `sap-contextid` — only `SAP_SESSIONID_*`,
`sap-usercontext` and the affinity it needs. Measured on an on-premise system with bare HTTP
(2026-10-13): a logoff without the context cookie ended the context and
released its lock; one carrying a stale (deleted) `sap-contextid` got 400 and
closed nothing.

### Uninterruptible spans

The connection does **not** track locks — it does not know one exists, what
object it covers, or what would release it. Pairing every LOCK with its UNLOCK is
`@mcp-abap-adt/adt-clients`' job, and it does it per object in its lock registry.

What this layer owns is that no deadline cuts such a span. A client deadline
closes the socket, and SAP then ends the synchronous request running on it — a
write in it lost — and leaves you an operation whose outcome you cannot
determine: a `LOCK` that may have succeeded server-side, with a handle you
never received:

```typescript
connection.beginCriticalSection();
try {
  const handle = await lock(connection, 'ZCL_MY_CLASS');
  await update(connection, 'ZCL_MY_CLASS', handle);
  await unlock(connection, 'ZCL_MY_CLASS', handle);
} finally {
  connection.endCriticalSection();
}
```

While a section is active a request carries **no deadline at all** — not the
`timeout` you passed either, and no ceiling of the package's own (17.0.0
removed `SAP_TIMEOUT_CRITICAL`). The pair is reference-counted, so nesting is
safe.

This is **connection-wide**: while any section is active, every request on that
connection goes without a deadline, including one that has nothing to do with
the locked object. Those requests share one ABAP session, and a cut one leaves
that session in the same uncertain state during a span someone declared
sensitive precisely to avoid it.

Outside a section a request carries the `timeout` you passed, unchanged, and
nothing else: the CSRF fetch and the cloud preflight carry none either.
`IAbapRequestOptions.timeout` is still a required field of the contract; `0` is
none over HTTP, and the RFC wire reads it not at all.

### When the session is lost

Two different things can cost you the session, and they do not behave alike.

**The session was replaced** — a session cookie (`SAP_SESSIONID`) that changed
underneath you, the usual cause an idle timeout. What the request gets depends
on whether it is stateful (since 23.0.0):

- **a stateful request** (`LOCK`, `UNLOCK`, anything the connection's session
  mode or the caller's `x-sap-adt-sessiontype: stateful` header marks stateful)
  rejects with `ADT_SESSION_REPLACED`: a lock handle you are carrying is now
  dead, which is the one thing you cannot work out for yourself;
- **a stateless request** holds no lock and no lock state, so the answer SAP
  gave it is valid and is returned as it came — a success resolves, a refusal
  rejects as itself — with `sessionLost: 'ADT_SESSION_REPLACED'` on that
  response or on that error (`IAdtWireResponse`, `IAbapConnectionError`,
  `@mcp-abap-adt/interfaces-adt-connection`, since 4.2.0). Only the request whose own
  answer showed the replacement carries it. The original instance is spent
  before the answer reaches you.

The connection's own exchanges inside a request (a CSRF fetch, a logon) have no
answer of yours to keep: a replacement seen on one is `ADT_SESSION_REPLACED`.
`connect()` forgets the identity between its own requests, so what it sets up
is never read as a replacement.
A resumed session (`createConnection({ …, session })`) whose answer names another
`SAP_SESSIONID` rejects `connect()` with SAP's answer, as before.

**The server says the session is gone** — an answer meaning the session it was
given no longer exists. This is **always** fatal, window or not: the connection
raises `ADT_SESSION_REPLACED` and stops being usable — stateless or not, unless
the same answer also changed the `SAP_SESSIONID`: a stateless refusal that does
both is a replacement first, that refusal, marked. Unlike a replacement,
nothing here suggests a working session to continue on — the one we had is
confirmed dead, and re-establishing silently is what let the old connector
carry on over a session the caller never opened.

The factory can complete a [stateless syntax check](#syntax-check-recovery-on-http)
after SAP explicitly rejects its CSRF token and the response confirms session
replacement. Recovery for other requests is the caller's decision. At the HTTP
wire level, the pooled-socket resend still applies only when no answer byte
arrived (see "Kept-alive connections, and the one resend" under the transports).

**A lost session spends the instance** (since 16.0.0), as `disconnect()` does.
After either of these — a stateless answer marked `sessionLost` included —
`connect()` and every request on the instance reject
`ADT_SESSION_ERROR.NOT_CONNECTED`, and a new session is a new connection.
`disconnect()` is still owed once. It sends the logoff only if the instance
still holds a live `SAP_SESSIONID`, and after a loss the connection has
already cleared its cookies, so it sends nothing.

**A replacement logs the replacing session off** (since 18.0.1). The answer
that replaced the session carried the `SAP_SESSIONID` of a new one, which SAP
opened and nothing will use; the connection sends it the same logoff
`disconnect()` sends — that cookie, no `sap-contextid`, the answer not read —
before it clears the cookies, so it does not stay in SM05 until its idle
timeout. `disconnect()` waits for that logoff's write, `flushGoodbye()` for
its answer; a `connect()` that found its session replaced rejects once it is
written. The old session SAP already ended, and a session reported gone
(`400 "Session not found"`) brought no new one: nothing is sent for either.
What reaches the caller is the replacement's answer above: `ADT_SESSION_REPLACED`
for a stateful request, SAP's answer marked `sessionLost` for a stateless one.
Over RFC the
conversation is the session and no answer can replace it.

**Over RFC, an RFC error can end the session** (22.0.0). When an RFC error
ends the stateful conversation — sap-rfc-lite releases it (`alive` is
`false`) — the session it carried is gone with its locks. The request rejects
`ADT_SESSION_REPLACED`, with the RFC call's fields as `rfc` (`key`, `group`,
`code`, `codeString`), and the instance is spent as above: `connect()` and
every request reject `ADT_NOT_CONNECTED`, nothing is sent, and no new
conversation is opened. Before 22.0.0 the next request went on, silently, on a
new session, its locks gone. Create a new connection for a new session. A
non-stateful conversation an RFC error ends is not the instance's session: it
is dropped as a failed reset drops it, the next call opens another, and the
instance goes on. The wire says it with `WireSessionLostError`; the connection
acts on that class, whichever wire throws it.

**A caught stateful session stays caught.** Once an external debugger caught
a call on the stateful RFC session, later calls on it are caught too, with or
without a passport, until it ends. The connection does not reset it: that
would drop its locks.

## Advanced Features

### Session ID Management

Session IDs are auto-generated (UUID) when connection is created:

```typescript
import { AdtOnPremConnector, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
console.log(connection.getSessionId()); // e.g., '7f3a8b2c-...'

// Or provide your own when creating connection
const connectionWithOwnId = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
  'custom-session-123');
console.log(connectionWithOwnId.getSessionId()); // 'custom-session-123'
```

### Switching Session Types

Dynamically switch between stateful and stateless modes:

```typescript
import { AdtOnPremConnector, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';
// Start in stateless mode (default)
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await connection.connect();

// Enable stateful for a series of operations
connection.setSessionType('stateful');

// Do stateful operations...
await connection.makeAdtRequest({ method: 'POST', url: '...' , timeout: 0 });

// Switch back to stateless
connection.setSessionType('stateless');
```

### Syntax check recovery on HTTP

On a modern HTTP connection built by `createConnection`, an ADT syntax check
(`POST /sap/bc/adt/checkruns` with an XML string body) is retried once during
the same call if SAP rejects the CSRF token and the response also shows that
the original session was replaced. The retry logs on with the same destination
and provider, then sends the check on a temporary session. A failure to log on
is the call's error. The temporary session is logged off and the original
connection remains spent. A successful retry still carries
`sessionLost: ADT_SESSION_REPLACED` so the caller can discard state tied to the
original session.

This applies to stateless checks outside a critical section. Stateful requests
and operations under an existing lock retain their session-bound behavior. A
check sent with `noResend: true` is not retried: the refusal is its answer.

### Request options: `noResend`, `noLog`, `stateless`

Optional flags of `IAbapRequestOptions` (`noResend`, `noLog`, `stateless`:
25.1.0; `rawText`: 25.2.0; `admitNotModified`: 25.2.2) change one request and nothing else; a request
without them behaves as before. In short:

- `noResend: true` — sent once: no CSRF recovery, no resend after the
  credential's renewal (the provider is not asked), no resend on a dead pooled
  socket, no syntax-check replay; the CSRF token fetch before a mutation still
  happens, once — no fallback endpoint, a token only from a `2xx` (its failure
  is the answer and the request is not sent); a
  `3xx` from SAP's endpoint is the answer, not followed.
- `noLog: true` — the connection writes exactly one line about the request,
  `ADT[<connection-id>/<request-id>] METHOD /path → STATUS (N bytes)` (or
  `→ no answer`; the prefix since 25.3.0), the path without its
  query, host or user; the wires write none of their own, two fixed-word lines
  aside (`CSRF token obtained`, and the cloud wire's
  `The server published no logoff resource; sending the platform logoff`); the thrown error keeps SAP's answer.
- `stateless: true` — stateless on HTTP and RFC whatever the session mode, over
  the caller's own `x-sap-adt-sessiontype` header in any letter case; the header
  and the `sap-contextid` cookie are stripped; the session mode stays.
- `rawText: true` — only the body you receive as the final answer changes: a
  success's `data`, or your error's `response.data`, is the exact text SAP
  sent. Everything inside the connection — CSRF recovery, session verdicts,
  replays, the credential provider, logs, the error's shape — reads what it
  reads without the flag, on the shipped HTTP client; an injected `httpClient`
  with defaults of its own (`transitional.forcedJSONParsing`, `responseType`)
  owns how its bodies look. HTTP
  decodes the declared charset when `TextDecoder` knows it, else UTF-8, the BOM
  kept, non-fatally: an invalid byte reads as U+FFFD. `noLog` counts the bytes
  that arrived. RFC: already the text of `MESSAGE_BODY`.
- `admitNotModified: true` — a `304 Not Modified` is the answer (its headers,
  an empty body), logged as an answer, instead of a refusal; every other
  status keeps its verdict and every resend stays as it is, on HTTP and RFC.

The whole contract, and why `noResend` exists: [README — Request options](../README.md#request-options-noresend-nolog-stateless).

### Starting Over

There is no local-only reset. Discarding the cookie does not end the ABAP
session — the server keeps it until its own timeout, and sessions are limited
per user — so starting over means telling the server, then connecting a NEW
instance. One connection instance is one session: after `disconnect()` (or a
failed `connect()` that logged off its session) `connect()` on it rejects
`NOT_CONNECTED`. Creating the new instance is yours — your own factory, or
`createConnection` — as mcp-abap-adt's server does with `createAbapConnection`
per connection:

```typescript
await connection.disconnect(); // ends the session on the server too
const next = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
await next.connect(); // a new session is a new instance
```

A connection that was connected must be disconnected, which is why this belongs
in a `finally`. The first `disconnect()` never throws, so it is safe there; a
second call on the same instance rejects `NOT_CONNECTED`, so let one path own
the call.

## Custom Logging

### Using Custom Logger

```typescript
import { AdtOnPremConnector, ILogger, OnPremHttpTransport } from '@mcp-abap-adt/connection';
import { BasicAuthProvider } from '@mcp-abap-adt/auth-providers';

class CustomLogger implements ILogger {
  info(message: string, meta?: any) {
    console.log(`[INFO] ${message}`, meta);
  }
  
  warn(message: string, meta?: any) {
    console.warn(`[WARN] ${message}`, meta);
  }
  
  error(message: string, meta?: any) {
    console.error(`[ERROR] ${message}`, meta);
  }
  
  debug(message: string, meta?: any) {
    if (process.env.DEBUG) {
      console.debug(`[DEBUG] ${message}`, meta);
    }
  }
}

const logger = new CustomLogger();
const connection = new AdtOnPremConnector(
  config,
  new BasicAuthProvider(config.username!, config.password!),
  new OnPremHttpTransport(() => ({}), logger, {
    client: config.client,
    baseUrl: config.url,
  }),
  logger,
);
```

## Error Handling

### Basic Error Handling

```typescript
try {
  await connection.makeAdtRequest({
    method: 'GET',
    url: '/sap/bc/adt/invalid/endpoint',
    timeout: 0,
  });
} catch (error) {
  const failure = error as {
    code?: string;
    response?: { status: number; data: unknown };
    message?: string;
  };
  if (failure.response) {
    console.error(`HTTP ${failure.response.status}:`, failure.response.data);
  } else {
    console.error('Network error:', failure.message);
  }
}
```

### Network Error Detection

The connection automatically detects network-level errors and prevents unnecessary retry attempts (the HTTP wire's one exception: a request whose pooled kept-alive socket ended before any byte of an answer is sent once more on a new connection — see "Kept-alive connections, and the one resend"; a second failure is the error). Network errors include:

- `ECONNREFUSED` - Connection refused (server not reachable)
- `ETIMEDOUT` - Connection timeout
- `ENOTFOUND` - DNS resolution failed (hostname not found)
- `ECONNRESET` - Connection reset by peer
- `ENETUNREACH` - Network unreachable
- `EHOSTUNREACH` - Host unreachable

When these errors occur, the connection:
1. **Does NOT attempt CSRF token retry** - network issues can't be fixed by retrying authentication
2. **Immediately throws the error** with clear network-related message
3. **Logs the error** with full context for troubleshooting

```typescript
try {
  await connection.makeAdtRequest({
    method: 'GET',
    url: '/sap/bc/adt/repository/nodestructure',
    timeout: 0,
  });
} catch (error) {
  const failure = error as {
    code?: string;
    response?: { status: number; data: unknown };
    message?: string;
  };
  // Check for specific network error codes
  if (failure.code === 'ECONNREFUSED') {
    console.error('Cannot connect to SAP server - check VPN connection');
  } else if (failure.code === 'ETIMEDOUT') {
    console.error('Connection timeout - server not responding');
  } else if (failure.code === 'ENOTFOUND') {
    console.error('Cannot resolve hostname - check SAP URL');
  } else if (failure.response) {
    console.error(`HTTP ${failure.response.status}:`, failure.response.data);
  } else {
    console.error('Request failed:', failure.message);
  }
}
```

**Best Practices:**
- Always handle network errors separately from HTTP errors
- Network errors indicate infrastructure issues (VPN, DNS, firewall)
- HTTP errors (401, 403, 404, etc.) indicate application-level issues
- Use error codes to provide specific user guidance


## API Reference

### `AbapConnection` Interface

`AbapConnection` is an alias for `IAbapConnection` — the contract every
connection satisfies, including RFC:

```typescript
import type { AbapRequestOptions } from '@mcp-abap-adt/connection';
import type { IAdtWireResponse } from '@mcp-abap-adt/interfaces-adt-connection';
interface AbapConnection {
  connect(): Promise<void>; // REQUIRED before any request
  // The answer's `data` is `unknown`; the caller names no type for it
  // (interfaces-adt-connection 5).
  makeAdtRequest(options: AbapRequestOptions): Promise<IAdtWireResponse>;
  getBaseUrl(): Promise<string | undefined>; // undefined over RFC: no HTTP origin
  setSessionType(type: "stateless" | "stateful"): void;
  getSessionId(): string | null; // client-side conversation id
}
```

Anything beyond that is **not** on the contract. `getSessionMode()` and the
session lifecycle (`disconnect()`, `isConnected()`, `getSessionIdentity()`) live
on the connectors — both of them, over either wire — so reach for them through a
connector type or through the `ISessionLifecycleAware` atom, not through a bare
`IAbapConnection` somebody handed you.

### `AdtOnPremConnector` / `AdtCloudConnector`

One per system, each handed an auth provider:

```text
class AdtOnPremConnector<
  TCredential extends IAuthProvider = IAuthProvider,
  TTransport extends IOnPremTransport = OnPremHttpTransport,
> {
  constructor(
    config: SapConfig,
    credential: TCredential,
    transport: TTransport,
    logger?: ILogger | null,
    sessionId?: string,
    session?: string, // an existing session to take over; HTTP wires only
  );
}

class AdtCloudConnector<
  TCredential extends IAuthProvider = IAuthProvider,
  TTransport extends ICloudTransport = CloudHttpTransport,
> {
  constructor(
    config: SapConfig,
    credential: TCredential,
    transport: TTransport,
    logger?: ILogger | null,
    sessionId?: string,
    session?: string, // an existing session to take over
  );
}
```

The difference is what each does with the session: on-prem takes it from the
establishing call and gives it back with the platform's ICF logoff; cloud opens
one at `/sap/bc/adt/core/http/sessions` and gives it back through the logoff
resource the server links to in the same answer — or, when it links none, with
the platform's ICF logoff, sent exactly as on-prem. Not by `DELETE` on the
session's own address: from inside that session it answers `200` and ends
nothing (measured on a BTP trial, 2026-10-12).

**Both take a transport, and neither defaults one.** What differs is the CHOICE,
and the type parameter is where that is said: `TTransport` is bound to
`IOnPremTransport` on one and to `ICloudTransport` on the other, so on-prem
admits HTTP or RFC while "cloud over RFC" does not compile — there is no such
deployment. The parameter also records what a connection was built with, so a
signature can ask for `AdtOnPremConnector<IAuthProvider, RfcTransport>` and be
given one, instead of taking any connection and casting. A transport of your own
decides itself where a request goes; implement the optional `admitAddress(url)`
to refuse an address before the credential is asked.

### `HttpTransport` / `RfcTransport`

What a request travels over, and everything true of that wire: addressing,
establishing, and whatever session state it keeps.

```text
new HttpTransport(
  agentOptions?,
  logger?,
  { client?, baseUrl, httpClient?, logWire?, maxLoggedBodyChars? },
)
new RfcTransport(
  connect: RfcConversationFactory, // (logon) => IRfcConversation, and its logon `language`
  logger?,
  { logWire?, maxLoggedBodyChars? },
)
```

`HttpTransport` is the ordinary wire, and you name it because the connector
takes no default. In practice you name one of its two subclasses — the session
mechanism is what differs, and `OnPremHttpTransport` / `CloudHttpTransport` are
what the connectors' type parameters admit. An HTTP wire is built with its
`baseUrl`, required: a path a caller sends is put on it, and the requests the
wire makes on its own — the CSRF fetch, the cloud preflight, the platform's
logoff — go to its origin; the cloud logoff goes to the link the system
publishes. The connection hands the wire no address. An absolute URL is sent
only when it is on that origin (scheme, host and port), and a redirect is
followed only to the same host name or a subdomain of it, with the port setting
unchanged and never from `https` to `http`, each hop checked against the one
before it; anything else is refused (25.2.3). A hop whose `sap-client` query
values differ from the request's (its query and `params`) — another value, a
second occurrence even of the same value, one added or one removed — is refused
too, before anything is sent to it (25.3.0): see
[Where a request goes](../README.md#where-a-request-goes). `httpClient`, optional
(20.0.0), is how the wire reaches the network — an `HttpClientFactory`:
`create(agents)` returns the axios instance every request goes through, built
from the wire's two pooled agents (`{ httpAgent, httpsAgent }`) when it first
sends, and anew when a logon offers other TLS material; `logoffRequest(options,
onResponse)` returns the Node `ClientRequest` a logoff goes out on, whose
`finish` is the write `disconnect()` resolves at. Left out, it is the exported
`nodeHttpClient` — axios over those agents, Node's `http` / `https` for the
logoff — so nothing changes for a wire built without it. A test double goes
here, under the wire, so what the wire adds to its own requests still runs.
A client with an adapter of its own, and proxy settings (the client's or the
environment's), decide themselves where the bytes go: the rule above is held by
the shipped client and its adapter.
`RfcTransport` you build
with `rfcConversationFrom(rfcConfig)`, which takes the RFC config's stated
address, `client` and `language` as they are and loads the SAP NW RFC SDK only
when a conversation opens. It states that `language` as the factory's logon
language. A request's `sap-language` (header or query parameter) is compared
with the logon language of the conversation that would carry it — the `lang`
its logon carries: the provider's where it writes one, else the factory's. A
non-stateful request naming another one goes on a conversation logged on in
it, opened for that call and closed after it, and a stateful one is refused
before it is sent — a session cannot change its language. See the README, "A request's
language over RFC".

**What the wire takes from the credential.** The provider writes it, the wire
carries it; the wire never reads `config.username` or `config.password`.

- HTTP takes TLS material (`cert`, `key`, `pfx`, `passphrase`) at logon and builds
  its `https.Agent` from it. `agentOptions` stays for what is not the credential
  — `ca` and `rejectUnauthorized`. The server certificate is verified unless
  `agentOptions.rejectUnauthorized` is `false`, or — with that left unset —
  `TLS_REJECT_UNAUTHORIZED` or `NODE_TLS_REJECT_UNAUTHORIZED` is exactly `0`;
  trust a self-signed system with `ca` rather than turning verification off
  (see [MIGRATION-11.0.md](./MIGRATION-11.0.md)). A later logon offering different material
  replaces the client; the cookie jar and CSRF token are the session's and stay.
  HTTP refuses logon parameters.
- **Kept-alive connections, and the one resend** (19.0.1). The HTTP wires pool
  their sockets over `http:` and `https:` alike (Node.js's global-agent options:
  `keepAlive`, `lifo`, an idle socket closed after 5 s; your `agentOptions` win
  over `https:`, so `keepAlive: false` there turns the pool off). A server may
  close an idle kept-alive connection just as a request is written onto it; that
  request is lost unread. So, as a **named exception to "no retries"**: a request
  that went out on a socket taken from the pool, and whose socket ended with no
  byte of an answer read (`ECONNRESET` — "socket hang up" — or `EPIPE`), is sent
  once more, on a new connection, with the same cookies, session headers, CSRF
  token and body — the ABAP session and its locks are the cookies', not the
  socket's (measured on-premise, 2026-10-23). Nothing else is resent: not a
  request on a socket opened for it, not one that read any byte of an answer, not
  one after a redirect, not a stream body, not the logoff, and never a second
  time. The resend is visible only as a `debug` line in fixed words. **The risk,
  stated:** a server that read the request and died before writing a byte of its
  answer would run it twice; for a socket the server closed while it was idle,
  that does not happen. Without the resend, a cleanup `UNLOCK` died so and the
  enqueue lock stayed until SM12 (mcp-abap-adt#314).
  The logoff goes out on a connection of its own, with `Connection: close`,
  whatever your `agentOptions` say.
- **Two more named resends** (named in 21.0.0; the behaviour is older). Beside
  the one above, a request is sent once more in exactly two cases — each at most
  once for a request, never a second time:

  - **The CSRF recovery.** SAP refused the request over its CSRF token — a `403`
    "CSRF token validation failed", or an answer whose body names the CSRF token
    — or answered `401` to a `POST`, `PUT` or `DELETE` sent while the wire held
    no token. The wire fetches a token in the same session (its cookies kept; one
    fetch, no retry) and sends the request once more, authorized anew. Not a plain
    retry: the request was refused for what it carried — a stale or missing token
    — and goes again carrying something different, the fresh token; sent as it
    was, it would only be refused again. A resend that fails ends the request: a
    session verdict or the credential's refusal is thrown, anything else rethrows
    the error the recovery started from.
  - **The credential's renewal.** A `401`, or a logon the system refused, goes to
    the provider (`rejected()`); when it answers Ok, the request — or the logon —
    is authorized again and sent once more, in the same session. Not a plain retry
    either: the provider renewed what the attempt carries, and the attempt carries
    the new credential. One per request: a second refusal is `AuthRefusedError`
    (refused again), and the provider is not asked twice. A `403` never goes to
    the provider.

  Nothing else is sent again: a failed request — the CSRF token fetch included
  (21.0.0) — is its own error. A request with `noResend: true` (25.1.0) gets none
  of these three resends, and follows no redirect: see
  [Request options](#request-options-noresend-nolog-stateless).
- RFC takes logon parameters (a password, or SNC settings) on every conversation
  it opens, the session's own and each per-call one. RFC refuses TLS material,
  and a provider that writes no logon parameters (a bearer token) cannot log on
  over RFC: the open fails, the provider is asked, and you get its refusal.
- A failed RFC open is thrown as `WireLogonError` with the SDK's own error as
  `cause`, so a provider can read the SDK's `key` and message. Its own message
  is fixed words (`The logon failed`, with the status when the wire has one),
  never the cause's text (25.0.0).
- **A failed RFC call carries `rfc`** (22.0.0): `{ key, group, code,
  codeString }` (`IRfcErrorInfo`, `codeString` one of `RFC_RCS`, both from
  `@mcp-abap-adt/interfaces-adt-connection`), checked once where the wire
  receives the SDK's error — own data properties only, nothing read out of a
  message. An error the SDK did not name carries no `rfc`. `rfc` is carried on
  every conversation, stateful or not. The message is the call's, in fixed
  words built from `rfc` — `RFC call to SADT_REST_RFC_ENDPOINT failed:
  <codeString>`, or `… failed: the SDK did not name the failure` without `rfc`
  (25.0.0; before, it quoted the SDK's text, which names the partner's
  `host:port`, the time and the kernel's source module). The connection's log
  lines about a failed call, close or reset say the same words. The top-level
  `code` is not set —
  except when the error ended the stateful conversation: then the message is
  the session-lost one ("The RFC conversation that carried this connection's
  SAP session has ended; …") and `code` is `ADT_SESSION_REPLACED`, the instance
  spent (README, "RFC").
- **The `SAP-PASSPORT` header is the RFC call's passport** (22.0.0). Its name
  read without case, its value hex-decoded and handed to sap-rfc-lite as
  `call(…, { passport })` for that call only, on whichever conversation carries
  the request; it is not sent as a header field (`SADT_REST_RFC_ENDPOINT` reads
  none). A value that is not hex, or the header named twice, is refused before
  anything is sent, the value never quoted. No header: no passport, the call as
  before.

**`logWire` dumps the wire, and is off.** With it on, `RfcTransport` adds three
debug lines per request — the header fields, the request body and the response
body — which is what tells you a payload was mis-serialised before it reached
`SADT_REST_RFC_ENDPOINT`. Credential header values (`Authorization`, any
`Cookie`, anything matching `token`, `secret`, `password`, `credential` or an
API key) are replaced with `[redacted]`, the names are kept, and a body is cut
at `maxLoggedBodyChars` (2000 by default) so a class source does not arrive as
one multi-megabyte line — `0` logs the size alone, `Infinity` asks for the
whole body, and a negative or `NaN` ceiling falls back to the default instead
of throwing. Read what you captured before pasting it anywhere: a
body is not redacted, only clipped.

It is a flag and not something inferred from the logger, because `ILogger` has
no level predicate — `logger?.debug()` cannot tell an enabled debug channel
from one that discards. Without the flag, every caller who passes a logger at
all would pay to build a copy of every body on the wire and throw it away.
`HttpTransport` writes no body lines at any setting, so "turn debug on" means
different things on the two wires; this is the only one that can be asked for
the payload.

**The refusal preview is opt-in on both wires** (25.3.0). The fields of the
connection's `Request failed` line carry a preview of a refusal's body
(`data`) only when the wire says it may: `logWire` on, in the options object of
`RfcTransport` and of the HTTP wires alike (`createConnection`: `rfc` /
`http`). Then it holds at most `maxLoggedBodyChars` and at most 200 characters
of what is logged, on one line — escaped first, then cut, never inside an
escape; a limit of `0` gives none. A wire of your own says its limit with the
optional `loggedBodyChars()`; one without it keeps 200.

**Every line of one exchange carries its ids** (25.3.0): `RFC[<connection-id>/<request-id>]`
on the wire's lines (`→`, `HEADERS`, `BODY`, `←`, `RESPONSE BODY`, `call failed`)
and `ADT[<connection-id>/<request-id>]` on the connection's (`Executing …`,
`Request succeeded …`, `Request failed …`, and a `noLog` request's one quiet
line), the ids being the `sap-adt-connection-id` and `sap-adt-request-id` the
attempt was sent with — the credential provider's writing included — `-` for
one it does not carry. Group a captured log by the prefix and each answer sits
with its request; each record is one line (bodies, URIs and status texts
escaped). See README, "Pairing a request with its answer in the log", for the
escapes and what each line names.

The two differ in what they have, not in what they are asked:

| | HTTP | RFC |
|---|---|---|
| session is | an ICF session, addressed by `SAP_SESSIONID` | the conversation itself |
| `establish()` | earns a CSRF token, and the cookies with it | nothing to earn |
| cookies | a jar, replayed on every request | none, ever |
| affinity | `sap-adt-saplb`, to stay on one app server | none |
| visible in | SM05 | SMGW → Logged on Clients |

### `CSRF_CONFIG` and `CSRF_ERROR_MESSAGES` (New in 0.1.13+)

Exported constants for consistent CSRF token handling across different connection implementations:

```text
// Imported from '@mcp-abap-adt/connection'; shapes, not runnable code.

// CSRF_CONFIG structure:
const config = {
  ENDPOINT: '/sap/bc/adt/core/discovery',  // CSRF token endpoint
  FALLBACK_ENDPOINT: '/sap/bc/adt/discovery',  // asked only after a 404 or 501 there (BASIS < 7.52)
  REQUIRED_HEADERS: {
    'x-csrf-token': 'fetch',
    'Accept': 'application/atomsvc+xml'
  }
};

// CSRF_ERROR_MESSAGES structure:
const messages = {
  FETCH_FAILED: (attempts: number, cause: string) => string,
  NOT_IN_HEADERS: 'No CSRF token in response headers',
  REQUIRED_FOR_MUTATION: 'CSRF token is required for POST/PUT requests but could not be fetched'
};
```

**Use case:** When implementing custom connection classes (e.g., Cloud SDK-based), use these constants to ensure consistent CSRF token handling:

```typescript
import { CSRF_CONFIG, CSRF_ERROR_MESSAGES } from '@mcp-abap-adt/connection';
import { executeHttpRequest } from '@sap-cloud-sdk/http-client';

export class CloudSdkAbapConnection {
  async fetchCsrfToken(baseUrl: string): Promise<string> {
    // One request, and the fallback endpoint only when the first answers
    // 404 or 501 — the way this package fetches its own: no retry, no delay. A
    // failed request is its own error.
    const ask = (path: string) =>
      executeHttpRequest(
        { destinationName: this.destination },
        { method: 'GET', url: `${baseUrl}${path}`, headers: CSRF_CONFIG.REQUIRED_HEADERS }
      );

    let response;
    try {
      response = await ask(CSRF_CONFIG.ENDPOINT);
    } catch (error) {
      const status = error?.response?.status;
      if (status !== 404 && status !== 501) throw error;
      response = await ask(CSRF_CONFIG.FALLBACK_ENDPOINT);
    }

    const token = response.headers['x-csrf-token'];
    if (!token) throw new Error(CSRF_ERROR_MESSAGES.NOT_IN_HEADERS);
    return token;
  }
}
```


### The credential, and how a refusal is classified

For SAP BTP cloud systems, hand `AdtCloudConnector` a token provider from
`@mcp-abap-adt/auth-providers` 6.0.0 (connection 13.x to 15.x work with `^6.0.0`): `TokenAuthProvider.fixed(token)` is a token with
nothing behind it, `TokenAuthProvider.from(refresher)` takes an `ITokenRefresher`
and renews a token the system refused. Obtaining tokens in the first place is
`@mcp-abap-adt/auth-broker`'s job, not this package's.

```text
new AdtCloudConnector(
  config,
  TokenAuthProvider.from(refresher),   // or TokenAuthProvider.fixed(token)
  new CloudHttpTransport(() => ({}), logger, { client: config.client, baseUrl: config.url }),
  logger,
);
```

#### When the credential is refused

The connection speaks four calls to whatever `IAuthProvider` it holds, and
never asks what kind it is:

| call | when |
|---|---|
| `prepare()` | once, in `connect()`, before the wire opens |
| `establish(logon)` | at each logon the wire performs |
| `authorize(request)` | before every attempt of every request — including the CSRF fetch, the cloud preflight and each resend; not the logoff, which carries only the session's cookie |
| `rejected(rejection)` | the system said no |

**Each request asks the provider.** Nothing is cached by the connection, so a
token the provider renewed is on the very next attempt.

**How failures are classified:**

| answer | what happens |
|---|---|
| **403** "CSRF token validation failed", or a **401** to a mutation that holds no CSRF token yet | the wire's own CSRF recovery: a token fetched in the same session (its cookies kept) and one resend. None of this discards the session or opens another |
| any other **401** — a mutation's with a CSRF token cached included — or a logon the system refused | put to `provider.rejected({ at, status?, error })`. On Ok the request is authorized again and sent **once more**, in the same session; on no, `AuthRefusedError` whose cause is a copy of SAP's 401 (`status`) |
| the same refusal after an Ok | the verdict. The provider is not asked again — asking would invite a second renewal — and you get an `AuthRefusedError` saying the credential was refused again after the provider renewed it |
| **403** | propagates untouched, never put to the provider. The server authenticated the caller and refused the action anyway, so a new credential is the same caller — usually the body names the authorization object |
| anything else | untouched |

The one more attempt keeps the request's own lease and generation, so
stale-request fencing applies to it: a request from a superseded session asks
nobody and gets its error back. After a rejection `at: 'request'` it goes out on
the same session; after a rejection `at: 'logon'` the wire logs on again — token
dropped, established anew — before the resend.

**No 401 opens a new session.** One instance is one session: nothing discards
the session's cookies to open another and retry there. A mutation that meets a
401 with a CSRF token cached is put to the provider like any other 401; on Ok it
is resent on the same session with the same token, inside a critical section or
not, and if SAP did replace the session the instance is spent: a stateful
request fails with `ADT_SESSION_REPLACED`, a stateless one gets the resend's
answer marked `sessionLost` (since 23.0.0). Before 16.0.0, outside a critical section, that mutation
discarded the session and retried in a new one on the same instance, a GET
401 on a wire with no cookies fetched a token to open one, and a GET 401 with
cookies held was resent once before the provider was asked; all three are
gone. If you
want a new session after a 401, create a new connection.

**A dead session can look like a refused credential.** When SAP answers the
resend with the same session cookie and no `Set-Cookie`, the connection cannot
tell a dead session from a refused credential: the 401 comes back a second time,
and the request ends as `AuthRefusedError` with the refused-again verdict
(`at: 'request'`), not `SESSION_REPLACED`. The connection stays connected on
that session. If you suspect the session is gone, `disconnect()` and create a
new connection; if you held a lock, treat it as lost and redo the work under a
new lock there.

One credential retry per request: the upfront token fetch before a mutation and
a later rejection draw on the same allowance.

```typescript
import { AuthRefusedError } from '@mcp-abap-adt/connection';

try {
  await connection.connect();
} catch (error) {
  if (error instanceof AuthRefusedError) {
    // error.refusal is an IAuthProviderError: decide on its kind and facts;
    // .reason / .hint are the words to show (the message is `reason — hint`).
    // error.at is 'prepare' | 'logon' | 'request'; error.cause is a copy
    // (`WireFailure`: code, status, rfc) of the provider's throw when it threw,
    // else of the wire's error.
    if (error.refusal.kind === 'credential-refused') {
      // the credential itself was refused
    }
    console.error(error.message);
  }
  throw error;
}
```

`refusal` is the provider's, `cause` says the error the wire raised by its facts,
so a network failure stays visible even when a provider words it as a credential
problem: an `Error` named `WireFailure`, its message `The failure: <facts>`, with
`code`, `status`, `rfc` and SAP's answer (`response`) as fields — never the value itself, whose text may
name a host and whose fields may hold the request's credential headers
(25.0.0). The provider was handed the value as it arrived
(`IAuthRejection.error`). A refusal is an `IAuthProviderError` minted by `@mcp-abap-adt/auth-errors`
— frozen, with a `kind` and `facts` from closed allowlists; relay it, never copy
it. Every provider answer is re-checked with `classifyOutcome`: a minted refusal
passes as the same object, one from another copy of `auth-errors` is rebuilt,
and anything else — a plain `{ reason }` from a JavaScript provider, a value that
is no outcome — becomes `connection` / `provider-threw`, "the credential provider
failed", its text in no message. A provider that throws is the same refusal,
with a copy of the throw as the cause.

The connection's own refusals:

| `kind` | `facts` | words |
|---|---|---|
| `logon-target` | `{ wire: 'rfc', refused: 'tls-material' }` | this wire carries no TLS material (RFC) |
| `logon-target` | `{ wire: 'http', refused: 'logon-parameters' }` | this wire takes no logon parameters (HTTP) |
| `connection` | `{ problem: 'provider-threw', at }` | the credential provider failed |
| `connection` | `{ problem: 'refused-after-renewal', at }` | the credential was refused again after the provider renewed it |
| `connection` | `{ problem: 'no-credential' }` | this connection has no credential to renew |

A wire of your own mints its target's refusals the same way
(`authError['logon-target']({ wire: 'unknown', refused })`); see
[MIGRATION-12.0.md](./MIGRATION-12.0.md).

**Concurrency.** Many requests meeting the same expired token each call
`rejected()`; the connection adds no single-flight of its own. They share one
renewal in flight only if the provider shares one: `TokenAuthProvider.from` asks
its refresher on each rejection, so they share one only if your refresher does.

**A refusal during `connect()`** is the same story: `prepare()` refused sends
nothing; a logon the system refused goes to `rejected({ at: 'logon' })`, and on
Ok the wire is closed and logged on once more. An `establish` refusal is the
provider's own verdict on this logon (SNC with no library, a certificate the wire
cannot take) and does not go to `rejected`.

### Configuration Types

```typescript
type SapConfig = {
  url: string;                    // SAP system URL
  client?: string;                // SAP client (optional for cloud)
  authType: 'basic' | 'jwt';      // Authentication type
  
  // For basic auth
  username?: string;
  password?: string;
  
  // For JWT auth
  jwtToken?: string;
  
  // Note: Token refresh credentials (refreshToken, uaaUrl, etc.) are not used by connection package
  // Token refresh is handled by @mcp-abap-adt/auth-broker package
};
```

## Examples Directory

See [examples/](../examples/) for complete working examples:

- `basic-connection.js` - Simple connection example
- `basic-connection.js` - Basic authentication example
- See [examples/README.md](../examples/README.md) for full list

## Best Practices

1. **State the three axes**: the connector says which system, the provider says which credential, the transport says which wire. Nothing is detected, and a connection that had to guess would guess wrong on the case that matters
2. **Enable Stateful Mode**: Use `setSessionType('stateful')` for LOCK / UNLOCK and stateless mode for intervening GET / PUT
3. **Token Refresh**: For cloud systems, use `@mcp-abap-adt/auth-broker` for token refresh functionality
4. **Session State Persistence**: Use `@mcp-abap-adt/auth-broker` for session state persistence
5. **Handle Errors Gracefully**: Wrap requests in try-catch blocks and check `failure.response` for HTTP errors
6. **Use Proper Logging**: Implement custom logger for production systems with appropriate log levels (logger is optional)
7. **Session ID Management**: Session IDs are auto-generated (UUID) or can be provided when creating connection
8. **Switch Session Types**: Use `setSessionType()` to dynamically change between stateful/stateless modes

See [CHANGELOG.md](../CHANGELOG.md) for the version history.

## Next Steps

- Token refresh functionality is now in `@mcp-abap-adt/auth-broker` package
- Session state persistence is now in `@mcp-abap-adt/auth-broker` package
- See [INSTALLATION.md](./INSTALLATION.md) for installation instructions
