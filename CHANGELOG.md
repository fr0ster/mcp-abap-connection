# Changelog

All notable changes to the `@mcp-abap-adt/connection` package will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [25.3.0] - 2026-12-29

### Added

- **`http` option of `createConnection`**: `{ logWire?, maxLoggedBodyChars? }`
  for the HTTP wires, beside `rfc`; the HTTP transports take the same two
  fields in their options object. They govern the refusal preview only (see
  Changed).
- **`IWireBodyLogOptions`**, exported: the type of those two fields.
- **`loggedBodyChars()`**: optional on `IAdtTransport` — how many characters
  of a body a log line about a request on the wire may carry (`0` for none);
  a wire without it keeps 200. `RfcTransport` and the HTTP transports answer
  it.

### Security

- **axios `^1.23.0`** (was `^1.16.0`): 1.20.0 carries GHSA-6746-99mh-37fc and
  GHSA-26pv-57r2-4g6r (an `allowAbsoluteUrls` bypass with a slash-only
  `baseURL`). axios 1.22 and later also take `Authorization` and `Cookie` off a
  redirect hop that changes the origin; a hop the HTTP wire follows — the same
  host name or a subdomain of it, the port setting unchanged, `http` up to
  `https` ([25.2.3](#2523---2026-12-19)) — still carries the `Authorization`
  and `Cookie` the hop before it sent, as they went on the wire (one value per
  name), and nothing the first hop did not send: a credential in the URL's
  userinfo still reaches only a same-origin hop. Every other hop is refused as
  before.
- **A redirect that changes the request's `sap-client` is not followed.** A hop
  whose `sap-client` query parameter (any case, `sap-client[]` too, the name
  read decoded) differs from the request's (its query and `params`) — another
  value, a second occurrence even of the same value, one added where the
  request had none, or one removed — is refused before anything is sent to it ("The system answered
  with a redirect that changes the sap-client of the request; the redirect was
  not followed."). A hop that keeps it, or names none when the request named
  none, is followed as before.

### Changed

- **Every log line of one exchange carries the request's ids, so an answer
  pairs with its request exactly.** The RFC wire's lines read
  `RFC[<connection-id>/<request-id>] → METHOD URI`, `… HEADERS:`, `… BODY (n chars):`,
  `… ← status text (n bytes)`, `… RESPONSE BODY:` and `… call failed: <codeString>`
  (were `RFC → …`, `RFC HEADERS:`, …, `RFC call failed:`); the connection's own
  read `ADT[<connection-id>/<request-id>] Executing …`, `… Request succeeded with status N`,
  `… Request failed: …`, and a `noLog` request's one quiet line
  `ADT[<connection-id>/<request-id>] METHOD /path → STATUS (N bytes)` (or `→ no answer`;
  was `METHOD /path → …`); so do the other lines about one request (the
  upfront CSRF fetch that failed, the CSRF retry, a network error, a late
  answer fenced, `Session lost` when a request's answer showed it). The ids
  are the `sap-adt-connection-id` and `sap-adt-request-id` each attempt was
  sent with — the credential provider's writing included; over RFC, the
  header fields serialised into the call — `-` for one it does not carry. In
  a value `\`, `/`, `]`, `,` and a lone `-` are escaped, and a line break or a
  lone surrogate is `\xNN` / `\uNNNN`, so the prefix reads back
  unambiguously. The lines of the upfront CSRF fetch, a session it finds
  replaced included, carry the ids the request will be built with, before any
  credential writes.
- **One record is one line:** the RFC wire's URI, status text and body
  previews are written with the same escapes (a backslash `\\`, a line break
  `\xNN` / `\uNNNN`), so a multi-line body no longer leaves untagged
  continuation lines; the `HEADERS` line stays JSON; the `Executing` line's
  method and URL are escaped too. The preview of a refusal's body in the
  fields of `Request failed` (`data`) is escaped the same way and follows the
  wire's body limit: over RFC none without `logWire`, at most
  `maxLoggedBodyChars` (and 200) characters of what is logged — escaped
  first, then cut, never inside an escape. Optional `loggedBodyChars()` on
  `IAdtTransport` says a wire's limit. Nothing sent to SAP changes. A log
  matcher on the old
  prefixes must allow the bracket. See
  [README — Pairing a request with its answer in the log](README.md#pairing-a-request-with-its-answer-in-the-log).
- **The HTTP wires' refusal preview follows the same body setting as RFC.**
  `OnPremHttpTransport`, `LegacyOnPremHttpTransport` and `CloudHttpTransport`
  take `logWire` and `maxLoggedBodyChars` in their options object
  (`createConnection`: `http: { logWire, maxLoggedBodyChars }`, the type
  `IWireBodyLogOptions`) and answer `loggedBodyChars()`. The preview of a
  refusal's body in `Request failed` (`data`) is then none without `logWire`
  or with a limit of `0`, else at most `maxLoggedBodyChars` (default 2000) and
  200 characters of what is logged, on one line: escaped first, then cut,
  never inside an escape. **A wire built without them no longer previews a
  refusal's body**: pass `logWire: true` for the 200 characters as before. The
  HTTP wires still write no body lines of their own.

## [25.2.3] - 2026-12-19

### Fixed

- **A request goes only to the system the connection is for; an address on
  another origin is refused.** A request takes a path, or an address on the
  configured origin: the scheme, host and port of the configured `url` (an HTTP
  wire's `baseUrl`). Over RFC it takes a path.
- **A redirect to another host or port, or from `https` to `http`, is not
  followed:** configure the address the system answers at. One to the same host
  name or a subdomain of it with the port setting unchanged is followed, from
  `http` to `https` too.
- **The logoff follows no redirect,** and a cloud system reached over `https` is
  logged off over `https`: a logoff link published as `http` is not used, and
  the platform's ICF logoff is sent instead.

### Added

- Optional `admitAddress(url)` on `IAdtTransport`: a transport of your own may
  refuse an address before the credential is asked. Without it nothing changes.

See [README — Where a request goes](README.md#where-a-request-goes).

## [25.2.2] - 2026-12-01

One per-request option, declared by `IAbapRequestOptions` in
`@mcp-abap-adt/interfaces-adt-connection` 5.3.1 (the floor is now `^5.3.1`),
so that a conditional read can be answered `304`. A request without it
behaves exactly as on 25.2.1. See
[README — Request options](README.md#request-options-noresend-nolog-stateless).

### Fixed

- **`admitNotModified: true`** — a `304 Not Modified` is the caller's answer,
  with its headers and an empty body, instead of a refusal thrown and logged
  at error level. `makeAdtRequest` maps the option to the transport request's
  `validateStatus` (`2xx` or `304`), so both wires honour it, HTTP and RFC.
  Every other status keeps its verdict, and every resend stays as it is: the
  CSRF recovery, the resend after the credential's renewal and the
  dead-pooled-socket resend send the same request and admit the same. With
  `noResend` as well, `noResend`'s admission (`2xx` and `3xx`) already holds a
  `304`.

## [25.2.1] - 2026-11-23

### Changed

- **The optional RFC binding's floor is `@mcp-abap-adt/sap-rfc-lite` `^0.4.1`.**
  0.4.1 fixes two defects in the binding: a client stayed locked for good
  after a call whose preparation failed (no worker released its hold on the
  error path), and the per-client lock was released from another thread than
  the one that took it (undefined behaviour for `std::mutex`). Nothing in this
  package's code changes.

## [25.2.0] - 2026-11-22

One per-request option, declared by `IAbapRequestOptions` in
`@mcp-abap-adt/interfaces-adt-connection` 5.3.0 (the floor is now `^5.3.0`),
so that an abapGit file reads back as its original text. A request without it
behaves exactly as on 25.1.0. See
[README — Request options](README.md#request-options-noresend-nolog-stateless).

### Added

- **`rawText: true`** — changes only the body the caller receives as the
  final answer: a success's `data`, or the `response.data` of the error the
  caller gets, is the exact text SAP sent. Nothing internal changes: the CSRF
  recovery, the session verdicts (a replacement cookie included), the
  replays, the credential provider (`IAuthRejection.error`, and
  `AuthRefusedError.cause`), the log lines and the error's shape read what
  the unflagged path reads. That holds for the shipped HTTP client; an
  injected `httpClient` configured with defaults of its own
  (`transitional.forcedJSONParsing`, `responseType`) owns how its bodies
  look. Over HTTP the body is received as bytes (`responseType:
  'arraybuffer'`); from them the connection takes exactly what axios's
  defaults would have made (UTF-8, a leading BOM dropped, JSON parsed when it
  parses) for everything inside, and decodes the caller's text in the charset
  the `Content-Type` declares when `TextDecoder` knows it, else UTF-8, the BOM
  kept, non-fatally — an invalid byte reads as U+FFFD. It applies on every
  send the request takes (the ordinary one, `noResend`, the CSRF recovery's
  resend, the dead-pooled-socket resend, `createConnection`'s check replay)
  and to the refusal of the CSRF fetch made for a `noResend` request
  (`IAdtSessionContext.rawText`). A `noLog` line counts the bytes that
  arrived. `IAdtTransportRequest` carries the flag to the wire.

### Fixed

- Over HTTP a file's text came back changed: the wire read every body
  through axios's default `transformResponse`, which parses JSON even under
  `text/plain` — a JSON-object file arrived as an object, a JSON-string file
  without its quotes and its trailing newline. SAP's abapGit file resource
  answers only `text/plain; charset=utf-8`, so the fix is on this side:
  `rawText`.
- RFC needed no change: the body is the UTF-8 text of `MESSAGE_BODY`, never
  parsed, with or without the flag (now proven by a test).

## [25.1.0] - 2026-11-22

Three per-request options, declared by `IAbapRequestOptions` in
`@mcp-abap-adt/interfaces-adt-connection` 5.2.0 (the floor is now `^5.2.0`).
A request without them behaves as before. See
[README — Request options](README.md#request-options-noresend-nolog-stateless).

### Added

- **`noResend: true`** — the first failure is the caller's answer. Gated: the
  CSRF recovery (a `403` naming CSRF, any answer whose text holds
  `CSRF token`, a `401` to a mutation sent without a token), the resend after
  the credential's renewal (the provider is not asked), the HTTP resend on a
  dead pooled socket (#314's named exception, kept for every other request),
  and `createConnection`'s replay of a syntax check on a temporary session.
  The CSRF token fetch before a mutation still happens, and under the flag
  goes once too (no renewal after a `401`, no pooled resend, no redirect, no
  fallback endpoint, a token only from a `2xx`); its failure is the answer —
  SAP's refusal, its status and body, a `401` and a status a custom client
  resolved included —
  and the request is not sent. SAP-endpoint
  redirects: the request goes with `maxRedirects: 0`, and its status predicate
  admits `2xx` and `3xx`, so a `3xx` resolves as the answer while every other
  status is refused as before.
  Why: SAP refuses a bad CSRF token before any ADT resource handler runs
  (`CL_ADT_WB_RES_APP`: `handle_csrf( )` before `call_adt_rfc_endpoint`;
  `CL_REST_HTTP_HANDLER`: `handle_csrf_token` before the root handler; read on
  on-prem and cloud) — but the recovery also resends on any status whose text
  holds `CSRF token` and on a `401` to a token-less mutation, which a handler's
  own answer may carry after it ran. A request that may already have run when
  a replay would start is sent with `noResend`.
- **`noLog: true`** — nothing of the request or its answer reaches a log line:
  the connection's request lines, the refusal preview (at `error`, and the
  `404` at `debug`), the network-error and CSRF-recovery lines, the HTTP wire's
  resend and application-server lines, the CSRF-fetch and fence lines, and the
  RFC wire's URI, `logWire` headers and bodies, status text, conversation and
  cleanup lines. Exactly one line is written per request, by the connection:
  `METHOD /path → STATUS (N bytes)` or `METHOD /path → no answer`, with the
  fields `{ method, path, status, bytes }`, whatever path the request takes —
  a session loss reaches the caller as the error's `sessionLost`, not a
  warning. The path is an absolute URL's pathname (no user, password or host),
  a relative one without its query or fragment, or `<unparsable url>`, its
  line-breaking code points (C0, DEL, C1, U+2028, U+2029) in it and in the
  method written as `\xNN` / `\uNNNN`; a replayed syntax check writes no
  line of its own (its temporary session runs without loggers). Two
  fixed-word lines that name nothing of the request are the exceptions:
  `CSRF token obtained` and the cloud wire's `The server published no logoff resource; sending the platform logoff`. The error thrown keeps
  SAP's answer for the caller.
- `IAdtSessionContext` carries the request's `noResend` and `noLog` to the
  exchanges made for it (its CSRF fetch), and `IAdtTransport.ingest` takes an
  optional `{ noLog }`.
- **`stateless: true`** — the request goes stateless on HTTP and RFC whatever
  the session mode, and wins in `isStatefulRequest` over the flag and over a
  caller's `x-sap-adt-sessiontype: stateful` header in any letter case. The
  wires strip that header and the `sap-contextid` cookie from the request. The
  session mode is not changed: the next ordinary request follows it.
- `IAdtTransportRequest` carries the three flags to the wire (`stateless`,
  `noResend`, `noLog`, each `true | undefined`).

## [25.0.1] - 2026-11-21

### Fixed

- For HTTP connections made by `createConnection`, a stateless syntax check
  (`POST /sap/bc/adt/checkruns`) that SAP rejects with a CSRF validation error
  while replacing the session is retried once after logging on to a fresh
  session. A failed logon is returned to the caller. The temporary session
  is closed and the original instance remains spent.

## [25.0.0] - 2026-11-13

No error the connection hands out, and no line it logs, carries a thrown
value's text or a request's config: on every wire a failure is said by its
typed facts (`code`, `status`, `rfc`, SAP's answer as `response`) and fixed
words. A security fix, and breaking for code that read axios's own fields off
a connection's error or compared `AuthRefusedError.cause` with the original.
See [docs/MIGRATION-25.0.md](docs/MIGRATION-25.0.md).

### Changed — breaking

- **An HTTP failure is no longer the axios error.** It is an `Error` carrying
  SAP's answer as `response` (`status`, `statusText`, `headers`, `data`, as
  SAP gave them), `status` and `code`. It has no `config`, no `request`, no
  `isAxiosError` and no `cause`: `axios.isAxiosError(error)` and
  `instanceof AxiosError` are `false`.
- **`AuthRefusedError.cause` is a `WireFailure` copy**, typed
  `FailureCopy | undefined` (was `unknown`): `code`, `status`, `rfc`,
  `response` and the message `The failure: <facts>`. `cause === original` no
  longer holds; the provider still receives the original as
  `IAuthRejection.error`.

### Fixed — security

- **An RFC failure carries the SDK's typed fields, never its text.** A failed
  call's message quoted the NW RFC SDK's free text —
  `RFC call to SADT_REST_RFC_ENDPOINT failed: {"message":"partner '<host>:<port>' …"}`,
  with the gateway's address, the time and the kernel's source module — and a
  consumer handed that message on. It is now fixed words built from `rfc`:
  `RFC call to SADT_REST_RFC_ENDPOINT failed: <codeString>` (one of `RFC_RCS`),
  or `… failed: the SDK did not name the failure` when the SDK named none. The
  `rfc` field (`key`, `group`, `code`, `codeString`) and the top-level `code`
  are unchanged; the session-lost verdict's words were fixed already.
- The same for the log lines: a failed call (`RFC call failed: <codeString>`),
  a failed close (`RFC close error: …`) and a failed reset (`RFC reset failed,
  dropping the conversation: …`) name the return code only.
- `WireLogonError`'s message is fixed words — `The logon failed`, with
  `(status <n>)` when the wire gives one — never its cause's message. Its
  `cause` is the raw error as before, for the provider to read.
- The error for a missing `@mcp-abap-adt/sap-rfc-lite` no longer quotes the
  loader's text (paths on the machine).
- A conversation factory that throws while building the conversation (the
  SDK's client constructor, or a consumer's factory) was passed on as it
  threw. It is now `The RFC conversation could not be built: <codeString>`
  (or the fixed words), with `rfc` when the SDK named the failure; it is not a
  logon, so no provider is asked.
- **An HTTP failure is no longer axios's error.** The wire handed up axios's
  rejection as it was: its message names the host and port it could not reach
  (`connect ECONNREFUSED <host>:<port>`), and its `config` holds the request's
  `Authorization`, `Cookie` and CSRF headers. It is now an `Error` with SAP's
  answer as `response` (`status`, `statusText`, `headers`, `data`, as SAP gave
  them), `status`, axios's `code`, and the message
  `Request failed with status code <n>`; with no answer, `code` and
  `The request failed: <code>`. No `config`, `request`, `isAxiosError` or
  `cause`.
- **`AuthRefusedError.cause` is a copy.** It kept the wire's error (or the
  provider's throw) as it arrived — an axios error with its config, an RFC
  SDK error with its text. It is now an `Error` named `WireFailure`, its
  message `The failure: <facts>`, with `code` (its own, else the first down
  its `cause` chain), `status`, `rfc` and SAP's answer as `response`. The
  provider is still handed the wire's error as it arrived
  (`IAuthRejection.error`) — over HTTP the client's own rejection, over RFC
  the SDK's error: the SNC provider reads its message for GSS codes, and
  `readRejection` its `key`.
- **A `WireLogonError` that leaves `connect()` or `makeAdtRequest()`** carries
  such a copy as its `cause` (`outwardLogonError`), never the wire's raw error.
- **The WebSocket transport** hands its error handlers `<words>: <code>` with
  `code`, never the socket library's or the parser's error; a factory or a
  `send` that throws rejects the same way.
- A transport the consumer writes (`IAdtTransport`) hands up what it throws,
  and a failure that is not the credential's passes through as it raised it:
  its words are the consumer's.
- **Log lines** — a failed request (`Network error - cannot connect to SAP
  system`, the request error line), the CSRF fetch before a mutation and the
  CSRF retry, a failed establishment, a failed logoff (both lines), a cloud
  security session that could not be opened — say the failure's facts, or
  `no code was given`, never its message. An unparsable configuration URL is
  not quoted.

## [24.0.0] - 2026-11-12

The shared contract moves to `@mcp-abap-adt/interfaces-adt-connection` 5.
Breaking for code typed against `IAbapConnection` or `AbapConnection` that
names a type argument on `makeAdtRequest`. Nothing changes at run time. See
[docs/MIGRATION-24.0.md](docs/MIGRATION-24.0.md).

### Changed — breaking

- **The shared contract is `@mcp-abap-adt/interfaces-adt-connection` `^5.0.0`.**
  Its `IAbapConnection.makeAdtRequest(options)` takes no type parameter and
  answers `Promise<IAdtWireResponse>`, the answer's `data` `unknown`. The
  connectors' own `makeAdtRequest` keeps its generic signature, and a
  connector is assignable to version 5's `IAbapConnection`. Code holding a
  value typed `IAbapConnection` (or the `AbapConnection` alias) that names a
  type argument — `makeAdtRequest<string>(…)` — no longer compiles: drop the
  type argument and narrow `data` from `unknown`. README and docs/USAGE.md describe the version 5 contract.

## [23.0.0] - 2026-11-12

A stateless request keeps its answer when the SAP session was replaced
(fr0ster/mcp-abap-adt#354). Breaking for code that learned of the loss from the
`ADT_SESSION_REPLACED` rejection of a stateless request. See
[docs/MIGRATION-23.0.md](docs/MIGRATION-23.0.md).

### Changed — breaking

- **A stateless request whose answer shows the session replaced gets that
  answer.** A success resolves, a refusal rejects as itself; either carries
  `sessionLost: 'ADT_SESSION_REPLACED'`. The session is lost before the answer
  reaches the caller (the instance spent, the replacing session logged off), and
  nothing is sent again: no CSRF retry and no credential renewal start from it.
  A stateful request, the connection's own exchanges inside a request (a CSRF
  fetch, a logon) and an answer saying the session no longer exists that shows
  no replacement keep rejecting `ADT_SESSION_REPLACED`; `connect()` and a resumed
  session behave as in 22.x. A refusal that cannot take the mark (frozen,
  sealed) is answered by an object on top of it that reads through to it.

### Added

- `sessionLost` on the resolved response and on the rejected refusal, typed by
  `@mcp-abap-adt/interfaces-adt-connection` 4.2.0 (`AdtSessionLoss`).

### Fixed

- **The CSRF retry's refused resend is observed.** Its answer used to be dropped
  for the first attempt's `403` without being read, so a replacement on it went
  unnoticed.
- **A refusal whose body is absent or does not serialise is read like any
  other.** Its log preview threw (`JSON.stringify(undefined).slice`, a circular
  body) before the answer was observed, so the caller got a `TypeError` and a
  replacement on it went unnoticed; the preview is now empty instead.
- **A logger that throws on the success line no longer takes the answer.** The
  `REQUEST_SUCCESS` debug line is written as the failure lines are, its throw
  dropped.

### Dependencies

- `@mcp-abap-adt/interfaces-adt-connection` `^4.2.0`.

## [22.0.1] - 2026-11-12

### Fixed

- **Recognize SAP ICM session-expired HTTP 400 responses (fr0ster/mcp-abap-adt#355).**
  `Session Timed Out or Not Found` and `Session no longer exists` now follow the
  existing `Session not found` lifecycle, case-insensitively: the session is lost
  and the caller receives `ADT_SESSION_REPLACED`, including at LOCK. No automatic
  retry or session reopening is added; unrelated HTTP 400 responses are unchanged.

## [22.0.0] - 2026-11-12

Over RFC, a request carries its passport and a failure names its error by fields, and an RFC
error that ends the stateful conversation ends the instance's session: the connection does not
open a new one on its own. Breaking for code that went on with an instance after such an error,
and for code that read the passport from the endpoint's header fields. See
[docs/MIGRATION-22.0.md](docs/MIGRATION-22.0.md).

### Changed — breaking

- **An RFC error that ends the stateful conversation is the session lost.** When sap-rfc-lite
  releases the stateful conversation after a failed call (`alive` false, and not a close of
  ours), the request rejects `ADT_SESSION_REPLACED` with the call's `rfc`, the instance is
  spent, and every later request and `connect()` reject `ADT_NOT_CONNECTED` with nothing sent.
  Nothing opens a new session: with sap-rfc-lite 0.3.x the next request went on, silently, on a
  new one, its locks gone. A new session is a new connection.
- **The `SAP-PASSPORT` header is no longer a header field over RFC.** It becomes the RFC call's
  passport (below); `SADT_REST_RFC_ENDPOINT` never read it as a field.
- **`@mcp-abap-adt/sap-rfc-lite` ^0.4.0** (optional, as before), whose minor is itself breaking;
  **`@mcp-abap-adt/interfaces-adt-connection` ^4.1.0**.

### Added

- **A failed RFC call carries `rfc: { key, group, code, codeString }`** (`IRfcErrorInfo`;
  `codeString` one of `RFC_RCS`), checked once where the wire receives the SDK's error: own
  data properties only, no getter run, nothing read out of a message. `rfc` is carried on every
  conversation, stateful or not. The message is the call's (`RFC call to SADT_REST_RFC_ENDPOINT
  failed: …`, ending in fixed words when the thrown value cannot be described) and the top-level
  `code` is not set — except when the error ended the stateful conversation: then the message is
  the session-lost one and `code` is `ADT_SESSION_REPLACED` (above). Neither describing the
  thrown value nor a logger that throws — the wire's or the connection's — can replace that
  verdict or the call's `rfc`.
- **The passport over RFC.** A request's `SAP-PASSPORT` header (name read without case) is
  hex-decoded and handed to sap-rfc-lite as the call's own passport, for that call only, so a
  program started over RFC is caught by a terminal-mode external debugger listening for the
  passport's ids. A value that is not hex, or the header named twice, is refused before
  anything is sent, the value never quoted. No header: no passport. `IRfcConversation.call`
  takes an optional third parameter, `{ passport? }`.
- **`WireSessionLostError`**, exported beside `WireLogonError`: a wire's mark that the session
  it carries has ended. The connection acts on the class, never on the wire's kind.

### Changed

- **A non-stateful RFC conversation an RFC error ended is dropped**, not reset or closed (both
  would reject); the next call opens another, and the instance goes on.
- **An ADT exception type that is not an own key of the status table** (`toString`,
  `constructor`, `__proto__`) reads as `500`; it fell through to `200 OK` before.
- **No regular expression in the RFC wire:** the exception type and the header names redacted
  in the wire log are read by plain code, with the same results; the exception type in one
  linear scan.

## [21.0.0] - 2026-11-11

The CSRF token fetch asks once. Breaking for code that reads `CSRF_CONFIG.RETRY_COUNT` /
`RETRY_DELAY`, for a wire of its own that reads the establish context's `retries`,
`retryDelayMs` or `isFatal`, and for a subclass that calls `fetchCsrfToken` with retry numbers or
overrides `endsTheExchange`; a caller of `createConnection`, the connectors and `makeAdtRequest`
changes nothing. See [docs/MIGRATION-21.0.md](docs/MIGRATION-21.0.md).

### Changed — breaking

- **The CSRF token fetch is one request per endpoint, with no retry and no delay.** A logon
  against a closed port made four requests about a second apart and reported its failure some
  three seconds later; the recovery after a `403` "CSRF token validation failed" asked up to six
  times, two seconds apart. A failed request is its own error now: `connect()` rejects with it at
  once. The fallback endpoint `/sap/bc/adt/discovery` is still asked, once, only after
  `/sap/bc/adt/core/discovery` answered `404` or `501` (BASIS < 7.52) — it is not a retry. The
  named resend on a pooled socket that ended before any answer byte (#314) is unchanged.
- **Removed:** `CSRF_CONFIG.RETRY_COUNT`, `CSRF_CONFIG.RETRY_DELAY`;
  `IAdtEstablishContext.retries`, `.retryDelayMs` and `.isFatal` (with nothing retried it decides
  nothing: a session verdict carries no response, so the wire neither folds it in nor reads it as
  an absent endpoint); the `retryCount` / `retryDelay` parameters of the protected
  `fetchCsrfToken`, now `fetchCsrfToken(url, fence?)`; the protected `endsTheExchange`.

### Fixed

- **A CSRF token is read as one non-empty string.** Response headers come from outside the type
  system: an `x-csrf-token` that arrived as an array (the header twice), a number or an empty
  value was stored as the token; it is now no token — on a success the fetch fails
  `NOT_IN_HEADERS`, on a refusal nothing is kept.

### Documentation

- **The two other resends are named beside the #314 one**, in the README and USAGE ("Two more
  named resends"): the CSRF recovery (a token fetched in the same session and one resend after a
  refusal over the token) and the credential's renewal (one more attempt after `rejected()`
  answers Ok). Both are unchanged; each happens at most once for a request.

## [20.1.0] - 2026-11-09

A request runs in its `sap-language` over RFC as it does over HTTP.

### Fixed

- **`RfcTransport` honours a request's `sap-language`.** `SADT_REST_RFC_ENDPOINT` has no ICF
  logon: it ran every request in the conversation's logon language and ignored `sap-language`
  as a header, a query parameter or a body attribute — a class created with `sap-language: RU`
  on an EN logon got master language EN, where over HTTP it gets RU (measured on S/4HANA 2025).
  Now a non-stateful request whose `sap-language` (a header, or the query parameter in `params`
  or in the URL) names another language than the logon language of the conversation that would
  carry it — the `lang` its logon carries: the provider's where it writes one, else the
  factory's — goes on a conversation logged on in that language (its `lang` over any the
  provider writes), opened for that call and closed after it, whatever the answer — a logger
  that throws included; nothing is kept. A stateful request naming another language than the
  stateful conversation's is refused before anything is sent, in words naming both languages: a session cannot change its language. A request naming two different
  languages is refused the same way. Language keys are compared without case; the same
  language, or none, goes as before. `HttpTransport` is unchanged. Measured on E19 (2026-11-09):
  a class created over RFC with `sap-language: RU` on an EN logon reads back
  `adtcore:masterLanguage="RU"`.
- **`RfcTransport.close()` closes every conversation whatever a close or the logger does.** A
  stateless conversation whose close rejected, under a logger whose `debug` threw, stopped
  `close()` before the stateful conversation was closed. Every close-path log line is now
  written so that it cannot throw.

### Added

- **`RfcConversationFactory`**: what `RfcTransport` takes — the factory function, and its logon
  `language` where stated. `rfcConversationFrom(config)` states the config's `language`. A plain
  factory function still compiles; one that states no `language`, under a provider that writes no
  `lang`, has every request naming a `sap-language` treated as naming another one.

## [20.0.0] - 2026-11-08

An RFC destination states its own address. Breaking for an RFC config and for code that reads
`getBaseUrl()`, builds an HTTP transport by hand or reads the session context's `baseUrl`; an HTTP
config passed to `createConnection` or the connectors compiles and behaves as before. See
[docs/MIGRATION-20.0.md](docs/MIGRATION-20.0.md).

### Changed — breaking

- **`@mcp-abap-adt/interfaces-auth-sap` ^4.0.0 and `@mcp-abap-adt/interfaces-adt-connection`
  ^4.0.0** (from ^3.4.0 and ^3.0.0). `ISapConfig` is a union by `connectionType`: an
  `ISapHttpConfig` carries `url` and no RFC key; an `ISapRfcConfig` carries `client`, `language`
  and one address — `ashost` + `sysnr`, or `mshost` + `msserv` / `sysid` (or both) + `group` —
  and no `url`.
- **`rfcParamsFrom` / `rfcConversationFrom` take an `ISapRfcConfig` and read it as stated.** No
  host or system number from a URL (the `80NN` port convention is gone), no `SAP_SYSNR` from the
  environment, no `'000'` / `'EN'` / `'PUBLIC'` defaults, no trimming, no throw. `language` is the
  SDK's `lang`; `msserv`, `sysid` and `saprouter` are sent exactly when stated.
  `RfcMessageServerParams` is the "`msserv`, `sysid` or both" shape.
- **`createConnection`: each spec takes its own config shape** — `ISapHttpConfig` for the HTTP
  wires, `ISapRfcConfig` for RFC — and the spec is narrowed by the compiler, with no cast. A `null`
  or `undefined` spec fails with the runtime's own `TypeError`; any other value built past the
  types is refused in the fixed words, as before.
- **`getBaseUrl(): Promise<string | undefined>`**: the `url`'s origin over HTTP, `undefined` over
  RFC. An RFC config's construction parses no URL.
- **The HTTP transports take `baseUrl` as a required option**; a caller's path is put on it, and
  the CSRF fetch, the cloud preflight and the logoff go to its origin, as before.
  **`IAdtSessionContext` has no `baseUrl`**, and `establishSession` reads no `getBaseUrl()`.

### Added

- `SapHttpConfig` and `SapRfcConfig`, the two shapes of `SapConfig`.
- **`httpClient`, an option of the HTTP transports** (`HttpTransport`, `OnPremHttpTransport`,
  `LegacyOnPremHttpTransport`, `CloudHttpTransport`): an `HttpClientFactory` — `create(agents)`
  returns the axios instance the wire sends through, built from its two pooled agents
  (`HttpClientAgents`), and `logoffRequest(options, onResponse)` the Node request a logoff goes
  out on. Left out, it is the exported `nodeHttpClient`, which is what the wire used before:
  nothing changes for a wire built without it. A test double goes under the wire through it.
  `createConnection` passes it through for cloud + http, on-prem + http and on-prem + legacy-http
  (`httpClient` beside `agentOptions` in `CloudHttpSpec` / `OnPremHttpSpec`).

### Fixed

- **`sapConfigSignature` names the RFC address**: it carries `connectionType`, `ashost`, `sysnr`,
  `mshost`, `msserv`, `sysid`, `group`, `saprouter` and `language` besides `url` and `client`, so
  two configs that dial different servers no longer share a signature.

## [19.1.0] - 2026-10-23

The HTTP wire's sockets change (below: Fixed and the first two Changed entries; a minor release because `https:` now keeps sockets alive); the
dependency ranges are unchanged. The rest is the repository's own install, lockfile, tests and
workflows.

### Fixed

- **A request lost on a dead kept-alive socket is sent once more, on a new connection**
  (mcp-abap-adt#314) — a named exception to "no retries". Over `http:` the wire used Node.js's
  global agent, which keeps sockets alive; a server may close an idle one just as a request is
  written onto it, and the request is lost unread. After a `500` in a stateful session the cleanup
  `UNLOCK` failed so, with "socket hang up", and the enqueue lock stayed with the session — still
  alive — until SM12. Now a request that went out on a socket taken from the pool, and whose
  socket ended with no byte of an answer read (`ECONNRESET`, `EPIPE`), is resent once on a socket
  opened for it, with the same cookies, session headers, CSRF token and body: the ABAP session and
  its locks are bound to the cookies, not to the TCP connection (measured on an on-premise system,
  2026-10-23: an `UNLOCK` on a fresh connection with the same cookies and lock handle released the
  lock). Never resent: a request on a socket opened for it, one that read any byte of an answer,
  one after a redirect, one with a stream body, the logoff, and the resend itself. All methods
  qualify. The resend shows only as a `debug` line in fixed words. The risk, stated: a server that
  read the request and died before a byte of its answer would run a non-idempotent request twice —
  not what happens to a socket the server closed while idle.

### Changed

- **`https:` keeps its sockets alive too.** The HTTPS agent is built with Node.js's global-agent
  options (`keepAlive: true`, `scheduling: 'lifo'`, `timeout: 5000` — an idle pooled socket is
  closed after 5 s), as plain `http:` always had them, so a TLS handshake is no longer paid per
  request. Your `agentOptions` and the TLS material still win over these: `ca`,
  `rejectUnauthorized`, the client certificate are kept as before, and `keepAlive: false` there
  turns the pool off. The wire's own `http.Agent` replaces the global one, with the same options.
- **The logoff always goes out on a connection of its own**, with `Connection: close` — over
  `https:` also when your `agentOptions` say `keepAlive: true` (before, it then took a pooled
  socket, and "written" could be a write onto a socket the server had closed).
- **The 7-day release age is dropped** (it was added earlier in this section and never shipped). `.npmrc` sets neither `min-release-age=7` nor
  `min-release-age-exclude[]=@mcp-abap-adt/*`. The age gate conflicted with the gating
  `npm audit`: a security fix younger than the gate could not be installed while the audit blocked
  CI (seen 2026-10-22 with markdown-it 14.3.3). The defences that stay: `allowScripts` with
  `strict-allow-scripts=true` (no dependency install script runs), lockfile hashes,
  `npm ci --ignore-scripts` in CI, and the gating `npm audit`. Dependabot's own cooldown is
  unchanged.

### Security

- **`npm audit` finds nothing, dev dependencies included** (it found 21: 19 moderate, 1 high,
  1 critical). `follow-redirects` (under `axios`) 1.16.0 → 1.16.1 by a lockfile refresh within
  the declared ranges (GHSA-q3jh-wrc6-jgq8, GHSA-8r9p-f939-6h3c — the one that reached the
  runtime tree). The rest came with Jest: `handlebars` under `ts-jest` (GHSA-xw65-4hp5-5hc7,
  GHSA-8r5x-fm3f-whwj, GHSA-p8wg-vrv2-v86f) and `sprintf-js` under `babel-plugin-istanbul` →
  `@istanbuljs/load-nyc-config` → `js-yaml` 3 → `argparse` 1 (GHSA-hp3w-g68c-fv3c, no fixed
  release), and they left with it (below). `@biomejs/biome` 2.5.15, `@types/node` 25.9.9.
- **No dependency has an install script, and none may run one.** With Jest gone the tree has no
  package with an install script (it had two, `@parcel/watcher` and `unrs-resolver`, both
  Jest's). `allowScripts` in `package.json` is empty — no dependency is allowed one — and `.npmrc`
  sets `strict-allow-scripts=true`, so a new dependency with an unreviewed install script fails
  the install instead of running it. npm reads these settings in full from 11.19.0 (measured
  there); earlier npm 11 releases read part of them and npm 10, bundled with Node.js 22, none — so
  CI and the release workflow install with `--ignore-scripts`, and docs/INSTALLATION.md, "From
  Source", says `npm ci --ignore-scripts`. `.npmrc` does not set `ignore-scripts=true`: it would
  also skip this package's own `prepublishOnly` gate.
- **CI and the release workflow run `npm audit --audit-level=moderate`**, dev dependencies
  included, and run the tests through `npm run test:ci` instead of `npx jest`; the package scripts
  call Biome and `tsc` from the installed dependencies instead of through `npx`.
- The `brace-expansion` override is gone: the package was reachable only through Jest.

### Changed

- **The tests run on Node.js's own test runner (`node:test`), not Jest.** `npm test` (and
  `test:ci`, `test:shape`) runs `scripts/run-tests.mjs`: it compiles `src` with the tests by `tsc`
  (`tsconfig.test.json`) into the git-ignored `.test-build/`, afresh on every run, and hands the
  compiled `*.test.js` files to `node --test` — with Jest's default bound of 5 s a test from
  Node.js 24 on (`--test-timeout`; Node.js 22 applies that flag to a whole file, so there a test is
  bounded only by its own `timeout`); every `timeout` a test set under Jest is kept. `jest`, `ts-jest`, `@types/jest` and `jest-util`
  are no longer dev dependencies, `jest.config.js` is gone, and with them 1,600-odd packages of
  the dev tree. Every suite is converted as it was: `expect` → `node:assert/strict` (Jest's
  `toMatchObject` as `helpers/assertions.ts`'s `assertMatchObject`, the asymmetric matchers as
  the explicit checks they stood for), `jest.fn` / `spyOn` → `mock.fn` / `mock.method`, fake
  timers → `mock.timers`, `jest.doMock` / `isolateModules` → `helpers/moduleCache.ts` over
  `require.cache`. No production code changed. Same counts: 585 passed, 13 skipped (the live
  RFC/SNC blocks, still listed and skipped with their reason, none of their hooks run). One file
  or several: `node scripts/run-tests.mjs rfcLogon shapeCheck`; anything after `--` goes to
  `node --test`. The plain-node scenario of `dispatchedGoodbye` now runs compiled, without the
  transpiling `register.cjs`.
- **Every CI and release job is capped at 20 minutes** (`timeout-minutes`): on Node.js 22,
  `node:test` bounds no single test (`--test-timeout` there bounds a whole file), so a hung test
  would otherwise run until GitHub's 6-hour limit.

## [19.0.0] - 2026-10-22

### Changed (breaking)

- **`@mcp-abap-adt/sap-rfc-lite` `^0.3.2`** (optional dependency, was `^0.2.2`). 0.3 installs with
  no install script — `npm install` and `npm ci` compile nothing — and loads its prebuilt binding
  for linux-x64 (glibc), win32-x64 and darwin-arm64. **On any other platform** (linux-arm64,
  darwin-x64, Alpine, …) installing no longer compiles the binding: the install succeeds and the
  RFC wire fails when it loads sap-rfc-lite, until a binding built from sap-rfc-lite's repository
  is installed. At run time the RFC library is SAP GUI's 64-bit `sapnwrfc.dll` on Windows where
  installed, otherwise the SAP NW RFC SDK. The connection's API and the RFC wire's behaviour are
  unchanged. See [Migration to 19.0.0](./docs/MIGRATION-19.0.md); README, "RFC", says so.

## [18.0.1] - 2026-10-20

### Fixed

- **A replaced session no longer leaks the session that replaced it.** When an answer
  carried another session's `SAP_SESSIONID` (`ADT_SESSION_REPLACED` by the identity
  policy), the connection cleared its cookies and sent nothing, so a later `disconnect()`
  had no `SAP_SESSIONID` to log off and the session SAP opened under that answer stayed in
  SM05 until its idle timeout — one per replacement. That session is now logged off at
  the replacement, with the logoff `disconnect()` sends (its cookie, no `sap-contextid`,
  the answer not read), and then the cookies are cleared as before. `disconnect()` waits
  for its write and `flushGoodbye()` for its answer; a `connect()` whose establishment
  found the session replaced rejects once it is written, and sends no second logoff for
  it. A session reported gone (`400 "Session not found"`) and a `401` send nothing new.
  `ADT_SESSION_REPLACED` reaches the caller as before; no retry, no timer. Over RFC no
  answer can replace the conversation, so nothing changes there.

## [18.0.0] - 2026-10-16

Migrating from 17.x: [docs/MIGRATION-18.0.md](./docs/MIGRATION-18.0.md).

### Added

- **RFC through a message server and a logon group.** With `mshost` in the config,
  `rfcParamsFrom` / `rfcConversationFrom` dial the message server: `mshost`, `msserv` or
  `sysid` (one is required; a config with neither is refused naming both), and `group`
  (default `PUBLIC`), passed to the SAP NW RFC SDK as its own keys. The url then gives no host
  and no system number, and `SAP_SYSNR` is not read. `saprouter` is carried with either
  addressing. Needs `@mcp-abap-adt/interfaces-auth-sap` ^3.4.0, which adds those `ISapConfig` fields; the dependency is raised to it.
- `RfcMessageServerParams` and `RfcAddress` (`RfcConnectionParams | RfcMessageServerParams`)
  are exported; `RfcConnectionParams` gains an optional `saprouter`.
- **Not yet run against a live message server.** The address follows the SDK's own parameters
  and is unit-tested; `mshost` + `msserv` without `sysid` is accepted but unconfirmed. If the SDK
  refuses it, add `sysid`. The gated integration test covers it on a system that has one.

### Changed (breaking)

- **`rfcParamsFrom` returns `RfcAddress`** instead of `RfcConnectionParams`. Nothing changes at
  run time for a config without `mshost`, but a caller that read `.ashost` / `.sysnr` straight
  from the result no longer compiles: narrow first (`'ashost' in params`). See the migration note.

## [17.1.0] - 2026-10-13

What this package answers for is listed in [docs/SCOPE.md](./docs/SCOPE.md).

### Added
- **`disconnect()` without `connect()` on an instance built on a session.**
  An instance built with `session` (`createConnection({ …, session })`, or the
  connectors' sixth argument) may be disconnected without connecting:
  `disconnect()` sends the ICF logoff (`/sap/public/bc/icf/logoff`, on cloud
  too) with the handed cookies — no `sap-contextid`, no credential, no CSRF
  fetch or any other request before it, the credential's `prepare()` never
  called — resolves when the logoff is written, and spends the instance;
  `flushGoodbye()` waits for SAP's answer. A session string naming no
  `SAP_SESSIONID` sends nothing. Still once: a second `disconnect()` rejects,
  and `connect()` after it is refused as on any spent instance. For logging
  off a leftover session of a process that is gone. No new API; an instance
  built without `session` behaves as in 17.0.0.

## [17.0.0] - 2026-10-13

What this package answers for is listed in [docs/SCOPE.md](./docs/SCOPE.md).
See [docs/MIGRATION-17.0.md](./docs/MIGRATION-17.0.md).

### Breaking
- **No deadline of the package's own.** A client deadline closes the socket,
  and SAP then ends the synchronous request running on it — a write in it is
  lost. So:
  - `getTimeout`, `getTimeoutConfig` and `TimeoutConfig` are no longer
    exported (`src/utils/timeouts.ts` is gone), and no `SAP_TIMEOUT_*`
    variable is read;
  - a request carries the caller's `timeout`, unchanged, and nothing else;
    the CSRF fetch and the cloud preflight carry none (they were bounded by
    `SAP_TIMEOUT_CSRF`);
  - inside a critical section a request carries no deadline at all, not even
    the caller's (it was raised to `SAP_TIMEOUT_CRITICAL`, 600 s); the
    critical section itself is unchanged;
  - `GenericWebSocketTransport.connect()` sets no timer unless the caller
    passes `connectTimeoutMs` (the default was 15 s);
  - `IAdtEstablishContext.timeoutMs` is removed.
- **`IAdtTransport` has two new required members**, `resume(context, session)`
  and `sessionCookies()`. `HttpTransport` and its subclasses implement them;
  `RfcTransport` refuses `resume` and answers `null`. A custom wire adds both.

### Added
- **An instance on an existing session.** `createConnection({ …, session })`
  (and a sixth constructor argument, `session`, on `AdtOnPremConnector` /
  `AdtCloudConnector`) takes the cookies of a session that already exists.
  `connect()` then does not log on: it makes one request in that session
  without the credential — the CSRF fetch; on cloud with
  `x-sap-security-session: use` — and SAP's answer says whether the session
  is alive. Alive (a token, and the `SAP_SESSIONID` handed over, unchanged):
  the session is the instance's, a stateful request reaches its
  `sap-contextid`, and `disconnect()` logs it off as for any instance. Gone (a
  `401`, or any answer that is not the session's): `connect()` rejects with
  SAP's answer as it is, nothing is logged off, and the instance is spent.
  HTTP wires only: over RFC `session` is refused at construction.
- **`sessionCookies()`**: the instance's session cookies as the string
  `session` takes — the wire's jar without `sap-XSRF_*`; `null` before a
  session, after it ended, and over RFC. Never logged.

## [16.0.0] - 2026-10-13

What this package answers for is listed in [docs/SCOPE.md](./docs/SCOPE.md).

### Added
- **`createConnection(spec)`**, the recommended way to build a connection.
  The caller states `system` (`'cloud'` | `'onprem'`) and `transport`
  (`'http'` | `'legacy-http'` | `'rfc'`); the factory builds the matching
  connector and wire:
  - cloud+http → `AdtCloudConnector` + `CloudHttpTransport`;
  - onprem+http → `AdtOnPremConnector` + `OnPremHttpTransport`;
  - onprem+legacy-http → `AdtOnPremConnector` + `LegacyOnPremHttpTransport`;
  - onprem+rfc → `AdtOnPremConnector` + `RfcTransport(rfcConversationFrom(config))`.

  Nothing is inferred, `config.connectionType` included. Any other
  combination is refused at construction in fixed words. `client` and
  `baseUrl` come from `config`. `agentOptions`, `rfc`, `wireLogger`, `logger`
  and `sessionId` pass through as given. A new instance on every call: one
  instance is one session.

### Breaking
- **The per-request signal is removed** (added in 15.1.0), on
  `@mcp-abap-adt/interfaces-adt-connection` `^3.0.0` (was `^2.1.0`), which
  drops `IAbapRequestOptions.signal`, `ADT_REQUEST_ERROR` and
  `AdtRequestErrorCode`. No request rejects with `ADT_REQUEST_ABORTED`, and
  `IAdtTransportRequest.signal` and `IAdtEstablishContext.signal` are gone
  from the transport seam. Requests behave as in 15.0.1. Measured on an on-premise system
  (BASIS 816, 2026-10-12): ABAP neither cancels a request that reached it nor
  rolls back across requests, a connection is never shared between threads,
  and a logoff releases the locks — so the signal protected nothing.
- **One connection instance is one SAP session.** After `disconnect()`, after
  a failed `connect()` that received a session cookie (a `SAP_SESSIONID_*`;
  over RFC, an open conversation) — whether or not a logoff was sent for it —,
  or after
  a lost session (`ADT_SESSION_REPLACED`, detected and raised exactly as in
  15.0.1), the instance is spent. On a spent instance, `connect()` rejects
  with `ADT_SESSION_ERROR.NOT_CONNECTED` in fixed words, telling the caller to
  create a new connection, and asks the credential nothing; every request
  rejects `NOT_CONNECTED` too. After a lost session `disconnect()` is still
  owed once, and sends nothing: the loss already cleared the cookies. Every
  establishment attempt checks this, `connect()`'s internal logon retry
  included. A failed `connect()` that received no session cookie (401,
  network, a 200 with only `sap-XSRF_*`) may be retried. A new session is a new instance, created by the
  consumer (its own factory, or `createConnection`). Before 16.0.0 a
  disconnected instance could `connect()` again.
- **No 401 opens a new session on the same instance, and none is resent
  before the provider is asked.** Three recoveries are removed:
  - a mutation (POST / PUT / DELETE) refused with a 401 while a CSRF token
    was cached, outside a critical section, discarded the session's cookies
    and token and retried in a new session;
  - a GET refused with a 401 on a wire holding no cookies fetched a CSRF
    token to earn some, opening a session on an empty jar;
  - a GET refused with a 401 while the wire held cookies was resent once with
    them, before the provider was asked.

  All three now reach the provider like any other 401 (`rejected`); on Ok the
  request is resent once in the same session, and otherwise the caller gets
  `AuthRefusedError` carrying SAP's 401. What stays: the CSRF refetch for a
  403 "CSRF token validation failed" or a 401 to a mutation holding no token
  (cookies kept, one resend), and the provider's re-ask — both in the same
  session. A consumer that wants
  a new session after a 401 creates a new instance.
- **`disconnect()`, once.**
  - **It resolves once the logoff is WRITTEN**: its bytes handed to the
    socket (the node request's `finish`), or over RFC, once the close call
    has returned. It does not wait for SAP's answer, and it no longer
    returns at once as before.
  - Measured on an on-premise system (2026-10-12): with a long request running in the same
    stateful session, SAP queues the logoff behind it (answered ~96 s later
    through the connector; no answer in six minutes raw from a second
    thread). The lock is still gone afterwards, even when the client was
    killed with the answer pending. A connection dropped without a logoff
    keeps its locks.
  - Checked against this build on an on-premise system (2026-10-13): LOCK, then a long
    where-used in the same stateful session, then `await disconnect()` and
    an immediate process exit. The lock was still held 1 s later and free
    ~70 s after the exit, long before the 30-min idle timeout.
  - So a caller about to exit awaits `disconnect()`. No timer bounds the
    write: a server that never takes the bytes holds `disconnect()` until the
    socket fails, and that failure is logged, not thrown.
  - **A second call rejects** with `ADT_SESSION_ERROR.NOT_CONNECTED` in fixed
    words, whether it comes while the first is still writing or after it.
    It used to resolve. The first call is unaffected.
- **The logoff is sent if and only if the instance holds a live
  `SAP_SESSIONID_*`** it received, whatever the status of the answer that
  brought it. This applies on-prem and on cloud (`HttpTransport.holdsSessionCookie`).
  - A `connect()` that fails as a whole after the server opened a session —
    a cloud preflight's, or a 403/404 after logon, on core discovery and the
    fallback alike — logs that session off, and rejects only once the
    logoff is written.
  - A 404 on core discovery alone is not a failure: the fallback runs in the
    same session.
  - A 401 or a 200 with only `sap-XSRF_*` carries no session, and nothing is
    sent.
  - The on-prem rule used to be "established and holding any cookie".
  - On cloud, a session whose server linked no logoff resource is logged off
    through the platform's ICF logoff (`/sap/public/bc/icf/logoff`), sent
    exactly as on-prem: the session's cookies without `sap-contextid`, no
    session header, the write reported the same way. It used to be left to
    the server's timeout. Measured on a BTP trial with bare HTTP
    (2026-10-13): a preflight answered without a logoff link yet set a live
    `SAP_SESSIONID`; after the ICF logoff the same cookies got `401`, before
    it `200`. A linked logoff resource is used as before.
  - Evidence (on-premise ABAP code and measurement): `CL_HTTP_SERVER_NET->send_response`
    sets `SAP_SESSIONID` only when a security session was created, whatever
    the status, and the ICF logoff ends a session only when that cookie is
    present.
- **The cookie jar honours deletions.** A `Set-Cookie` with a past `expires`
  or `Max-Age=0` removes the cookie, so a deleted `SAP_SESSIONID` is no
  session. SAP's logoff deletes with a one-character value and
  `expires=Tue, 01-Jan-1980 00:00:01 GMT` (on-premise trace, 2026-10-13). An empty
  `SAP_SESSIONID` names no session either.
- **The logoff never carries `sap-contextid`**: only `SAP_SESSIONID_*`,
  `sap-usercontext` and the affinity it needs (`HttpTransport.logoffCookies`).
  Measured on an on-premise system with bare HTTP (2026-10-13):
  - A logoff without the context cookie ended the context and released its
    lock.
  - A logoff carrying a stale (deleted) `sap-contextid` got 400 and closed
    nothing.
- **The logoff goes out on a connection of its own** (`agent: false` over
  plain HTTP; the wire's TLS agent or a proxy's is kept). A 3xx answering it
  is its answer: it is not followed and not logged as a failure.
- **`flushGoodbye(timeoutMs?)` has no default bound.** Without an argument it
  waits for SAP's answer to the logoff for as long as it takes, and creates
  no timer; the library's own 5 s default is gone. With `timeoutMs` it waits
  at most that long and returns without throwing, as before.
- **`IAdtTransport.close(context, written?)`**: a wire calls `written` once
  its goodbye has left; `disconnect()` resolves at the first of that and the
  close settling. A custom wire whose close stays pending after its goodbye
  has left should call it.
- **Over RFC the close waits for a running call**: sap-rfc-lite 0.2.2's
  `close()` takes the invocation mutex a call holds until it returns.
  See [MIGRATION-16.0.md](./docs/MIGRATION-16.0.md).

### Changed
- `docs/SCOPE.md` lists what this package answers for; CLAUDE.md points to it.
- Docs: README (Quick Start starts with `createConnection`), USAGE,
  STATEFUL_SESSION_GUIDE, CLAUDE.md.
- Tests: "nothing is left unhandled" is proven under plain node
  (`src/__tests__/helpers/plainNode`), where the real process reports it —
  Jest's sandboxed `process` never does; `dispatchedGoodbye` runs there.

## [15.1.0] - 2026-10-12

### Added
- **The request's signal, at every send boundary, on HTTP and RFC.**
  `makeAdtRequest({ …, signal })` honours `IAbapRequestOptions.signal`
  (`@mcp-abap-adt/interfaces-adt-connection` `^2.1.0`, was `^2.0.0`). It is
  checked before the first send, before every resend (the CSRF recovery and the
  cookie retry of a GET included) and before the provider's `rejected()`; and
  every wait of the request races it — the provider's `authorize()` and
  `rejected()`, a logon (`establish()`), the token exchange, and over RFC the
  logon and `open()` of a conversation of its own, kept or throwaway. Once it
  aborts, nothing more of the request is sent, and the call rejects at once
  with `code: ADT_REQUEST_ERROR.ABORTED` (`'ADT_REQUEST_ABORTED'`) in fixed
  words: nothing of the request, the signal's reason or a server's text in
  them. A wait ends for that caller only — a provider's renewal behind it runs
  on for every other request, and what it answers late is handled and
  dropped. A token exchange the request started makes no further attempt; one
  already on the wire is not recalled, and the token it earns is the
  session's. The signal is checked once more right before every send, every
  send of the request's own token exchange and every RFC call, so an abort
  that lands after a wait answered still stops it. A
  conversation an RFC call
  opened for itself alone is closed when its `open()` answers. An aborted
  request leaves the session's CSRF token and cookies as they are.
- `IAdtTransportRequest.signal`: the caller's signal, handed to the wire for
  the waits it makes on the request's behalf before it sends. `RfcTransport`
  races its per-call logon and `open()` against it, and checks it before the
  call; no wire hands it to its client, because a request already sent is
  not recalled.
- `IAdtEstablishContext.signal`: the signal of the one request a token
  exchange is made for (its upfront fetch, its CSRF recovery); absent for
  `connect()`'s. `HttpTransport.establish` checks it immediately before each
  send of the exchange. The exchange is that request's alone, so stopping it
  takes nothing from another caller. A custom wire's `establish()` should do
  the same.

### Unchanged
- A request already sent is not recalled: the server may act on it, and its
  answer is the caller's. `timeout` still bounds an HTTP request.
- Without a signal, a request behaves exactly as in 15.0.1. `disconnect()`, its
  logoff and `flushGoodbye()` are not a caller's request and take no signal.

## [15.0.1] - 2026-10-12

The code is the same as 15.0.0.

### Changed
- The contract ranges are their current releases, as the auth stack (auth-providers 6.0.2,
  auth-stores 5.0.1, auth-broker 5.0.6) declares them: `@mcp-abap-adt/interfaces-utils`
  `^1.1.1` (was `^1.1.0`), `@mcp-abap-adt/interfaces-network` `^2.0.1` (was `^2.0.0`),
  `@mcp-abap-adt/auth-errors` `^2.2.1` (was `^2.2.0`); the optional
  `@mcp-abap-adt/sap-rfc-lite` `^0.2.2` (was `^0.2.1`). Their APIs are unchanged.
- Development: the dev dependency `@mcp-abap-adt/auth-providers` is `^6.0.2` (was `^6.0.0`);
  the lockfile is refreshed from the registry.
- README, INSTALLATION and USAGE: connection 13.x to 15.x work with auth-providers 6.

## [15.0.0] - 2026-10-12

### Breaking
- **On `@mcp-abap-adt/interfaces-adt-connection` 2.0.0** (was `^1.0.0`).
  `makeAdtRequest` mirrors the contract's `IAbapConnection.makeAdtRequest`,
  whose defaults 2.0.0 made `unknown`: `makeAdtRequest<T = unknown, D =
  unknown>`. An answer whose type is not named is `unknown`, so reading a field
  off it no longer compiles until the type is named or checked. Nothing changes
  at run time. 14.x declared the contract's 1.x while it was at 2.0.0, so a
  consumer on 2.x installed two copies; 15.0 holds one. See
  [MIGRATION-15.0.md](./docs/MIGRATION-15.0.md).

### Changed
- README and USAGE: the contract's `makeAdtRequest` is shown as it is
  (`IAdtWireResponse<T, D>` with `unknown` defaults), not as an
  `AxiosResponse`; the GET example names its XML body's type.

## [14.1.0] - 2026-10-12

### Fixed
- **A cloud connection's `disconnect()` now ends its security session.** The
  close sent `DELETE` on the session's own address, and the server ends a
  session that way only when the request runs in a DIFFERENT one; from inside
  it the answer is `200` and nothing is ended, so every closed connection left
  its session until the server's timeout. The close now sends the logoff the
  session document links to (`rel=…/sessions/logoff`). Measured on a BTP trial
  (2026-10-12): after the `DELETE` the session's cookie alone was still
  accepted 30 s later; after the logoff it is refused with `401` at once. When
  the server links no logoff resource, nothing is sent and the debug log says
  so.

### Changed
- **The logoff is sent as Eclipse ADT 3.60.3 sends it, on both wires**: the
  session's cookie and no credential, with `Accept: */*`,
  `sap-adt-request-id` and `sap-cancel-on-close: true`, and on the cloud
  `x-sap-security-session: use`. The service answers `sap-authenticated: not
  required`, so the credential the goodbye carried was handed to a public
  endpoint that ignored it; the provider is no longer asked, and a provider
  that refuses no longer keeps the session open. Measured 2026-10-12 on a BTP
  trial and on premise (BASIS 816): after `disconnect()` the session's cookie
  alone is refused with `401` at once and 10 s later.

## [14.0.1] - 2026-10-09

Documentation and development only; the code is the same as 14.0.0.

### Changed
- Docs (README, INSTALLATION, USAGE, INDEX, the examples, the 12.0 migration):
  connection 13.x and 14.x both work with auth-providers 6.0.0.
- Development: the auth error contract's shape check runs as a Jest test from
  `@mcp-abap-adt/auth-errors` 2.2.0 (`test:shape` in `prepublishOnly`); the
  copied script is gone and `lint:check` is Biome alone.

## [14.0.0] - 2026-10-08

### Breaking

- **The `sap-abap-auth` CLI is removed** (`bin/sap-abap-auth.js`, the `bin`
  field and its `files` entry). It duplicated `@mcp-abap-adt/auth-broker-cli`
  and was authentication logic in a package that does not authenticate. The
  library's API is unchanged. See [MIGRATION-14.0.md](./docs/MIGRATION-14.0.md).

### Removed

- The CLI, and `docs/JWT_AUTH_TOOLS.md` with it.
- The runtime dependencies only the CLI used: `open` and `commander`. The
  remaining runtime dependencies are `axios` and the `@mcp-abap-adt` contract
  packages.

## [13.0.0] - 2026-10-08

12.0.0 was published only on the `next` dist-tag; 13.0.0 is the release that
reaches `latest`.

### Breaking

- **connection moves to `@mcp-abap-adt/interfaces-auth` `^7.5.0`** (from
  `^6.0.0`), `@mcp-abap-adt/auth-errors` `^2.1.1` (from `^1.0.0`) and
  `@mcp-abap-adt/interfaces-auth-sap` `^3.3.0` (from `^3.2.0`). A process holds
  one interfaces-auth major, so a consumer on interfaces-auth 6 must move with
  it. See [MIGRATION-13.0.md](./docs/MIGRATION-13.0.md).
- interfaces-auth 7 adds the error kind `renewal-declined` and the
  configuration case `invalid-value`, adds the operation `renewal-strategy`,
  renames the operation `on-tokens-hook` to `persisting-tokens`, and removes the
  interactive outcome `browser-launch-failed`,
  `ITokenResult.refreshTokenDisposition` and `RefreshTokenDisposition`. A
  consumer that switches on kinds or operations, or reads the removed members,
  must follow. 7.1–7.5 add only members of code lists and new types
  (`IBrowser`, the authorization parts).
- **The providers come from `@mcp-abap-adt/auth-providers` 6.0.0.** It is the
  release built on interfaces-auth 7 and auth-errors 2, and the one this
  release is tested with. 5.x does not fit (unbranded refusals), and no
  auth-providers release fits connection 12.x.

### Unchanged

- Behaviour. connection mints and relays refusals of kinds `connection` and
  `logon-target` exactly as in 12.0.0; no code in `src` switches on the
  members that changed, reads `refreshTokenDisposition` or names the renamed
  operation, so only the dependency ranges and the lockfile moved.
- The lifecycle, the one credential retry per request, `WireLogonError`, and
  the guard against a request naming another SAP client.

### Changed

- `tools/check-provider-shape.mjs` is the byte-identical copy `auth-errors`
  publishes (2.0.0 through 2.1.1 ship the same file; the shape check's R1 test
  compares them).

### Development

- The devDependency `@mcp-abap-adt/auth-providers` is `^6.0.0` (from
  `^5.2.0`), and every suite runs the real 6.0.0 providers. The test-only 5.x
  adapter (`src/__tests__/helpers/legacyProvider.ts`, its table and its
  `afterEach`) is deleted, and so is its suite.
- The hand-run live probes in `scripts/` (`pr41-onprem-verify`,
  `pr41-rfc-headers-probe`, `pr41-rfc-lock`, `pr41-rfc-transport-probe`,
  `onprem-session-hold`) are removed: only Jest suites stay in the
  repository; the probes remain in the git history.
  The dev tree now holds one `@mcp-abap-adt/interfaces-auth` (7.5.0) and one
  `@mcp-abap-adt/auth-errors` (2.1.1).
- Two tests met 6.0.0 for real; neither is a change in connection's code:
  - `CertificateAuthProvider` 6.0.0 proves its material usable in `prepare()`,
    so the placeholder strings the certificate cases loaded were refused there.
    They load the throwaway `fixtures/tls` pair now.
  - A teardown test replaced `getAuthHeaders`, which the logoff never calls,
    and passed only because the adapter's extra awaits kept the logoff in
    flight past the assertion. It now breaks the logoff's own path
    (`credentialHeaders`) and waits for the dispatch.

## [12.0.0] - 2026-10-06

### Breaking

- **Refusals follow the authentication error contract.** connection moves to
  `@mcp-abap-adt/interfaces-auth` `^6.0.0` (from `^3.0.0`) and
  `@mcp-abap-adt/interfaces-auth-sap` `^3.2.0` (from `^2.0.0`), and depends on
  `@mcp-abap-adt/auth-errors` `^1.0.0`. A refusal is now an
  `IAuthProviderError`: a deep-frozen object with a `kind`, `facts` from
  closed allowlists, and `reason` / `hint` rendered from them, minted only by
  `auth-errors`. See [MIGRATION-12.0.md](./docs/MIGRATION-12.0.md).
- **`AuthRefusedError.refusal` is an `IAuthProviderError`.** Decide on
  `refusal.kind` and `refusal.facts`. `reason`, `hint`, `at`, `cause` and the
  `reason — hint` message are unchanged.
- **The constructor classifies the refusal it is given.**
  - A refusal minted by this copy of `auth-errors` is kept as the same object.
  - A `structuredClone`, or a refusal from another copy, is rebuilt from its
    kind and facts, with its words rendered anew and no diagnostics.
  - Anything else is `provider-threw` at `at`.
  - Text written into a clone's `reason`, `hint` or `diagnostics` therefore
    reaches neither `refusal` nor `message`.
- **A custom `ILogonTarget` builds its refusal through `auth-errors`**
  (`authError['logon-target']({ wire, refused })`). An object literal no
  longer compiles. A custom `IAuthProvider` answers minted refusals too.
- **The providers of `@mcp-abap-adt/auth-providers` 5.x do not fit
  interfaces-auth 6.0.0's `IAuthProvider`.** Use auth-providers 6.0.0 when it
  is published.

### Changed

- connection's own refusals keep their words and gain a kind:
  - the RFC wire's `this wire carries no TLS material (RFC)` is `logon-target`
    `{ wire: 'rfc', refused: 'tls-material' }`
  - the HTTP wire's `this wire takes no logon parameters (HTTP)` is
    `logon-target` `{ wire: 'http', refused: 'logon-parameters' }`
  - `the credential provider failed` is `connection` `provider-threw`
  - `the credential was refused again after the provider renewed it` is
    `connection` `refused-after-renewal`
  - `this connection has no credential to renew` is `connection`
    `no-credential`
  - `facts.at` of the first two `connection` refusals is the moment of the
    error that carries them
- **The connection re-checks every provider answer** with `classifyOutcome`:
  - a refusal minted by the same `auth-errors` passes as the same object
  - one from another copy is rebuilt from its kind and facts
  - anything else (a plain `{ reason }` from a JavaScript provider, a
    non-outcome) is `provider-threw`, and its text reaches no message
- **11.0.1 exported none of the refusal constants from its index.** Only
  `AuthRefusedError`, `AuthRefusalMoment` and `WireLogonError` were exported,
  and all three are unchanged. There is no `exports` map, so a deep import of
  `dist/connection/authErrors.js` was possible. Such an import loses
  `PROVIDER_FAILED` and `REFUSED_AGAIN`, which are now internal
  `providerFailed(at)` / `refusedAgain(at)`; `NO_CREDENTIAL_TO_RENEW` is a
  minted error; and `guarded(call, at)` takes the moment.
- `lint:check` also runs the contract's shape check
  (`tools/check-provider-shape.mjs --rules 4,5,6`, a byte-identical copy of
  the one `auth-errors` publishes): no type assertion to a contract type, no
  spread of an error, no diagnostics outside a listed site.

### Unchanged

- The lifecycle, the one credential retry per request, `WireLogonError`, and
  11.0.1's guard against a request naming another SAP client.

### Development

- auth-providers 6.0.0 is not published yet, so the tests keep the
  devDependency `@mcp-abap-adt/auth-providers` `^5.2.0`.
  - They run its providers through a test-only adapter
    (`src/__tests__/helpers/legacyProvider.ts`, never shipped). A closed table
    translates each 5.x refusal the suites produce to its builder call, and a
    test that meets any other 5.x refusal fails.
  - Until the move to auth-providers 6.0.0, the dev tree holds a second,
    nested `@mcp-abap-adt/interfaces-auth` 3.2.0 under auth-providers 5.2.0.
    The production tree holds only 6.0.0.
- **Lint warnings are errors now.** `lint:check` runs Biome with
  `--error-on-warnings`, and the tests are checked for unused imports and
  variables too. The 25 warnings it had are gone, each fixed rather than
  silenced:
  - Unused suppressions, imports and two dead test helpers are removed.
  - The session id `disconnect()` captured for a release record removed long
    ago is removed.
  - The RFC transport reads `SADT_REST_RFC_ENDPOINT`'s answer field by field
    with type checks instead of as `any`.
  - One suppression stays, explained: `makeAdtRequest<T = any, D = any>`
    mirrors `IAbapConnection` in `@mcp-abap-adt/interfaces-adt-connection`,
    whose defaults change there first.

## [11.0.1] - 2026-10-06

### Fixed

- **The SAP client is addressed from the first request on.** An HTTP wire
  given a `client` applied it only through the `sap-usercontext` cookie, which
  it held only once a response had set one — so the first request, the one
  that opens the session and earns the CSRF token, always landed in the
  system's DEFAULT client, and a wrong client failed one request late. Every
  request of `OnPremHttpTransport`, `LegacyOnPremHttpTransport` and
  `CloudHttpTransport` now carries the `sap-client` header and the
  `sap-usercontext=sap-client=<n>` cookie, the establishing call, the cloud
  session preflight and the goodbye included. Measured on an on-prem system:
  with client `999` the first request is now refused (`401`); before, it
  answered `200` from the default client.

### Changed

- **`X-SAP-Client` is no longer sent**, and `getAuthHeaders()` no longer
  returns it: ABAP ignores that header (`X-SAP-Client: 999` answers `200` from
  the default client; `sap-client: 999` answers `401`). The client is the
  wire's to address — `sap-client` over HTTP, the logon over RFC. A consumer
  that put `config.client` on the connection but not on the transport was
  never addressing the client over HTTP; pass it to the transport's `client`
  option.
- **A request cannot name another client.** A `sap-client` header, query
  parameter, `params` entry or `sap-usercontext` cookie, in any case, that differs from the transport's `client` — or
  names one when the transport was given none — is refused with an error
  before anything is sent; naming the same client passes, and the header goes
  out once. Another client is another logon (its own user, password, session
  and CSRF token), so it is another connection: sending it would have landed
  the request in that client with this one's session cookie and credential.
  Over RFC the client is fixed by the logon and nothing changes.

## [11.0.0] - 2026-10-04

### Breaking

- **The server certificate is verified by default.** Up to 10.x the HTTPS agent
  verified it only when `NODE_TLS_REJECT_UNAUTHORIZED` or
  `TLS_REJECT_UNAUTHORIZED` was `1`; with neither set it accepted any
  certificate — on every HTTP wire, `CloudHttpTransport` included. Now it
  verifies as Node does, and turns verification off only when told so:
  `agentOptions: { rejectUnauthorized: false }`, or — with `agentOptions`
  leaving it unset — `TLS_REJECT_UNAUTHORIZED=0` or
  `NODE_TLS_REJECT_UNAUTHORIZED=0`. Any other value (`1`, `false`, `no`, empty)
  verifies. `agentOptions.rejectUnauthorized` wins over the environment.
  A system with a self-signed or company-CA certificate that worked without
  any setting is now refused at the first request: trust its CA with
  `agentOptions: { ca }` (or `NODE_EXTRA_CA_CERTS`), or opt out explicitly.
  See [MIGRATION-11.0.md](./docs/MIGRATION-11.0.md).

### Added

- An opt-out is logged once per wire at debug level, in fixed words:
  `TLS: the server certificate is not verified (explicit opt-out)`. The old
  `TLS configuration: rejectUnauthorized=…` debug line is gone.

## [10.0.3] - 2026-10-02

### Changed

- **`@mcp-abap-adt/interfaces-auth-sap` `^2.0.0`** (was `^1.1.0`). This package
  takes `ISapConfig`, `SapAuthType` and `SapConnectionType` from it, which 2.0.0
  did not change (it moved the store contracts out to
  `@mcp-abap-adt/interfaces-auth-broker`). A consumer that also uses
  `@mcp-abap-adt/auth-providers` 5 or `@mcp-abap-adt/auth-broker` 4 — both on
  `interfaces-auth-sap` 2 — now installs one copy of it instead of two. No code
  change. The dev dependency `@mcp-abap-adt/auth-providers` moves to `^5.2.0`
  for the same reason.

## [10.0.2] - 2026-09-30

### Changed

- **Node.js 22, 24 or 26**: `engines` is `"^22 || ^24 || ^26"` (was `>=18.0.0`), the versions SAP BTP Cloud Foundry runs — the same range as `@mcp-abap-adt/auth-providers` 5.x, which 10.x consumers install beside it. Node 18 and 20 are end of life and no longer tested; CI runs 22, 24 and 26 on Linux and Windows, and the release builds on 22.

## [10.0.1] - 2026-09-30

### Fixed

- **A `close()` that throws synchronously is absorbed like one that rejects.**
  A custom wire's non-async `close()` that threw escaped before any `.catch` was
  attached: after a failed establishment it replaced the establishment error and
  skipped the clearing behind it, so the failed attempt's cookies survived into
  the next `connect()`; in `disconnect()` it made the method that never throws,
  throw. Every goodbye now goes through one path that absorbs both. `close()` is
  still called synchronously — the wires snapshot the cookie jar and the
  affinity headers on their first line, before the teardown clears them.
- **A request's own token fetch sends nothing once its session is gone.** The
  upfront token fetch before a mutation, a CSRF recovery fetch and the fetch
  after a refused logon awaited the provider's `authorize` before sending; a
  `disconnect()` and `connect()` in that window let one discovery request go out
  on the new session's cookies (no work request ever did). The request's lease
  is now checked after the provider has written, and the request ends
  `NOT_CONNECTED` with nothing sent. `connect()`'s own establishment is unchanged.
- **A resend answered "session not found" is `SESSION_REPLACED`, like the first
  attempt.** Only the first attempt's `400` went through the dead-session check;
  a resend — the one more attempt after a renewal (inside a critical section
  too), the CSRF resend, a GET resent with the session's cookies — surfaced the
  raw `400` and left the connection connected to a dead session. Every attempt
  now goes through the same check: the session is lost and the caller gets
  `SESSION_REPLACED`.
- **An answer to a request's token fetch that arrives after a reconnect is not
  folded into the new session.** The wire ingested an establishment answer's
  cookies and token itself, after the connection's fenced `observe`, so an old
  session's answer could overwrite the new session's jar. The connection now
  refuses such an answer from `observe` with a session verdict, which the wire
  hands up before folding anything in; the request ends `NOT_CONNECTED`.
  `connect()`'s own establishment is unchanged.
- **A resend refused after its session went away is `NOT_CONNECTED`**, not
  `AuthRefusedError` (refused again): the session the request was admitted to
  is gone, so the refusal says nothing about the credential.
- **A stale request ends `NOT_CONNECTED`, whatever stopped it.** When the
  session a request was admitted to goes away while the provider authorizes
  its first attempt, while it readies its wire, while the provider renews, or
  during one of the wire's resends (the CSRF resend, a GET resent with its
  cookies or after a token fetch), the caller gets `NOT_CONNECTED` — never the
  wire's `WireLogonError`, a network error, or the provider's
  `AuthRefusedError` about a session the request no longer holds. A session
  verdict (`SESSION_REPLACED`) still comes through as it is. What the server
  answered to an attempt sent while the session was current, other than a
  credential refusal, still reaches the caller as it is.

### Changed

- **`fetchCsrfToken`'s protected fourth parameter accepts a request lease as
  well as a session generation number.** A number keeps its 10.0.0 meaning: it
  fences what the connection does with the answer, not the wire's own ingest,
  and never stops the fetch being sent. Only a lease fences the send.
- **For custom-wire authors: `IAdtEstablishContext.observe` may throw.** For an
  answer that belongs to a session that is gone, it throws a `NOT_CONNECTED`
  session verdict. Call `observe` BEFORE your wire folds that answer into its
  own state, and fold nothing when it throws; `HttpTransport` already does. A
  wire that ingests first would write a gone session's cookies into the new
  session's jar.

### Documentation

- **A dead session inside a critical section.** `docs/USAGE.md` and
  `docs/STATEFUL_SESSION_GUIDE.md` now state the price of keeping a lock through
  a renewal: when SAP answers the resend with the same session cookie, a session
  it really lost ends the request as `AuthRefusedError` (refused again), not
  `SESSION_REPLACED`, and the connection stays connected. Treat the lock as lost
  and reconnect.
- **Renewal sharing.** `docs/USAGE.md` "Concurrency" no longer says providers
  that renew share one renewal in flight: requests share one only if the provider
  (for `TokenAuthProvider.from`, its refresher) does; the connection adds no
  single-flight.

## [10.0.0] - 2026-09-30

**The connection is the process on the `IAuthProvider` 3.0 contract.** It no
longer knows what a credential is: it asks the provider before every attempt,
puts a refusal the wire could not cure to the provider, and gives the caller the
provider's own words when the answer is no. The credential providers left with
it. See [`docs/MIGRATION-10.0.md`](docs/MIGRATION-10.0.md).

### Breaking

- **`@mcp-abap-adt/interfaces-auth` `^3.0.0`.** The connection calls `prepare`
  once, before the wire opens (it used to run after `transport.open()`);
  `establish` at each logon; `authorize` before every attempt of every request,
  including the CSRF fetch, the cloud preflight, the logoff and each resend; and
  `rejected` when the system said no. A provider written against 2.x does not
  type-check.
- **`IAdtSessionContext.authHeaders` is replaced by `authorize(headers)` and
  `logon(target)`.** A custom `IAdtTransport` fills a request it originates with
  `context.authorize(headers)` and calls `context.logon(target)` at each of its
  logons.
- **A refusal reaches the caller as `AuthRefusedError { refusal, at, cause }`,
  in the provider's words.** A 401 that survives the wire's own session recovery,
  or a logon the system refused, goes to `rejected()`; on Ok the request is sent
  exactly once more, and a second refusal is the verdict (the fixed reason "the
  credential was refused again after the provider renewed it"). A 403 never goes
  to the provider. A provider that throws is a refusal with the reason "the
  credential provider failed".
- **Inside a critical section a renewal keeps the session.** A mutation refused
  with a 401 while a CSRF token is cached used to drop the session and resend on
  a new one, losing the lock the section held. Inside `beginCriticalSection()`
  it now goes to `rejected({ at: 'request' })` and, on Ok, is resent on the same
  session with the same token; a session SAP replaced surfaces as
  `SESSION_REPLACED`. Outside a critical section the wire's recovery runs first,
  as before.
- **RFC: the factory takes the logon parameters.** `RfcTransport`'s first
  argument is `(logon) => IRfcConversation`, and every conversation it opens —
  the session's own and each per-call one — gets the parameters the provider
  wrote. `rfcConversationFrom(config)` returns such a factory. `rfcParamsFrom`
  returns the address only and no longer reads `username` / `password`;
  `RfcConnectionParams` loses `user` and `passwd`. A provider that writes no
  logon parameters (a bearer token) cannot log on over RFC.
- **HTTP takes TLS material at logon.** The agent is built from
  `{ rejectUnauthorized, ...agentOptions(), ...material }`, `material` being
  only the defined `cert`, `key`, `pfx` and `passphrase` the provider offered;
  the constructor's `agentOptions` stays for `ca` and `rejectUnauthorized`. A later logon offering
  different material replaces the client; the cookie jar and CSRF token stay.
  HTTP refuses logon parameters.
- **A failed RFC open is thrown as `WireLogonError`** carrying the raw
  `sap-rfc-lite` error as `cause`, not wrapped in `Failed to open RFC
  connection: …`.
- **An RFC open that fails for any reason, a network one included**
  (`RFC_COMMUNICATION_FAILURE`, say), goes to the provider and reaches the
  caller as `AuthRefusedError` at `'logon'` — the provider's words, or the fixed
  "refused again" reason after its Ok — with the SDK error only in `cause`.
- **A 401 while HTTP establishes its session** is thrown at once as
  `WireLogonError { status: 401 }` and is not retried by the establishment's own
  retry loop.

### Added

- `AuthRefusedError` and `WireLogonError`, exported. `WireLogonError { cause,
  status? }` is the mark a wire puts on a failure that is a refused logon, so a
  consumer's own wire can say the same thing; it decides nothing.
- `AuthRefusalMoment` (`'prepare' | 'logon' | 'request'`), exported.
- `docs/MIGRATION-10.0.md`.

### Removed

- **`BasicAuthProvider`, `TokenAuthProvider`, `SamlAuthProvider`,
  `CertificateAuthProvider` and `FileCertificateMaterialLoader`** — they are in
  `@mcp-abap-adt/auth-providers` ^5.0.1, which this package depends on for
  tests only. `TokenAuthProvider` is built with `.fixed(token)` or
  `.from(refresher)`; `new TokenAuthProvider(x)` is gone.
- `CredentialAbapConnection.getHttpsAgentOptions`, `buildAuthorizationHeader`
  and `isUnauthorized`; `AbstractAbapConnection.recoverSession` and
  `discardSession`; `src/utils/tokenRefresh.ts` and `src/auth/ntlm.ts` — nothing
  read them.

### Fixed

- **A stale CSRF token under Basic is no longer read as a refused password.**
  The wire's session recovery runs first; only a 401 that survives it reaches
  the provider.
- **Every resend is re-authorized.** The recovery resends used the
  `Authorization` read once before the first attempt; a renewed token was never
  on them.
- **The wire's recovery no longer hides a credential failure.** A failed retry
  of a CSRF recovery, a swallowed token fetch, and the upfront token fetch
  before a mutation used to throw the original error or send the mutation
  anyway; an `AuthRefusedError`, a `WireLogonError` or a surviving 401 goes on
  to the provider instead. One credential retry per request, whichever comes
  first.
- **Documentation.** The README, `docs/USAGE.md` and the other guides no longer
  import providers from this package, and no longer say that a 401 surfaces with
  nothing renewing behind it or that `renew()` on an `IRenewableCredential` is
  the seam. Concurrent requests meeting one expired token each call
  `rejected()`; a provider that renews may share one renewal in flight
  (`TokenAuthProvider.from` only if its refresher does).

## [9.4.2] - 2026-09-27

### Changed

- **`@mcp-abap-adt/sap-rfc-lite` `^0.2.1`** (was `^0.2.0`). 0.2.0 on npm was
  packed with a stale `lib/`: its JS client has no `resetServerContext`, so
  this connector found no reset and fell back to a new RFC connection per
  stateless call — correct, but a full RFC run took about 1010 s instead of
  about 684 s. 0.2.1 is packed from `src/`. Raising the minimum makes npm
  replace a locked 0.2.0 too, since it no longer satisfies the range.

## [9.4.1] - 2026-09-27

### Fixed

- **`sap-abap-auth --version` printed `0.1.0`** — a number written into the CLI, not the package's. It reads `package.json` now.

### Added

- **`version` as a command, and `-v`**, for `sap-abap-auth`: `help` / `--help` / `-h` and `version` / `--version` / `-v` — the same set in every CLI of the family, each answering before anything starts or connects.

## [9.4.0] - 2026-09-27

### Changed

- **`@mcp-abap-adt/sap-rfc-lite` `^0.2.0`** (was `^0.1.0 || ^0.2.0`), still an
  optional dependency. The range let an install that already had 0.1.0 in its
  lockfile keep it: npm does not move a locked version that still satisfies
  the range, so 9.3.4's context reset never reached it, and every stateless
  RFC call opened a conversation of its own (~0.67 s instead of ~0.24 s,
  measured on an on-premise system). With 0.2.0 required, every stateless
  call reuses one conversation and resets its server context. A minor
  release, not a patch: support for 0.1.x ends and the behaviour of an
  install that had it changes. No API changes.

  **What a consumer does:** reinstall with the SAP NW RFC SDK visible, so the
  optional native build of 0.2.0 succeeds (npm drops a failed optional build
  silently). The check for a client without `resetServerContext` stays as a
  guard; with 0.2.0 it is not taken.

## [9.3.4] - 2026-09-27

### Changed

- **Release the RFC context reset under an available package version.** npm
  already contained version `9.3.3`, so this release carries the RFC stateless
  context reset as `9.3.4`. With `sap-rfc-lite` 0.2.0, stateless calls reuse a
  conversation and reset its server context after each call; older clients
  continue to open a conversation per call. See the `9.3.3` entry below for
  measured behavior and performance.

## [9.3.3] - 2026-09-27

### Changed

- **Over RFC, stateless calls reuse a conversation and reset its server
  context when supported.** `@mcp-abap-adt/sap-rfc-lite` 0.2.0 adds
  `resetServerContext()` (`RfcResetServerContext`), so each call gets a clean
  ABAP context without logging in again. Measured on E19, this took about
  0.24 s per call, compared with 0.67 s when opening a conversation each time.
  Concurrent calls use a separate conversation so they cannot run between a
  previous call and its reset. If reset fails, that conversation is closed.
  With `sap-rfc-lite` 0.1.x, calls continue to use a new conversation each.
  Create, read after create, two lock/write/unlock rounds and delete passed on
  one E19 connection.

## [9.3.2] - 2026-09-27

### Fixed

- **Over RFC, a request that is not stateful runs on a conversation of its
  own.** `RfcTransport` carried everything on one conversation, one ABAP
  session, so whatever a program left in it stayed:
  - after a package was created or written, every further write or delete of
    it answered 400 PAK/058 "Package … is already locked" (`CL_PACKAGE`'s
    instance buffer);
  - a read straight after a create answered 400 SADT_RESOURCE/007.

  Now the conversation `open()` makes carries the requests marked `stateful`
  (the lock and its release), and every other request opens one of its own
  and closes it when it answers. That is Eclipse ADT's split over JCo: one
  stateful enqueue session, every other call in a session of its own.
  Measured on E19, one connection: create, read, two lock/PUT/unlock rounds
  and a delete all pass. The price is a logon per non-stateful call — about
  0.5 s on E19, against about 0.1 s for the call itself.

  Stateful is decided the same way on both wires (`isStatefulRequest`): the
  connection's flag, or a session header the caller wrote itself. And a call
  whose own conversation is still logging on when the wire is closed sends
  nothing: it closes that conversation and refuses, rather than delivering a
  `PUT` or `DELETE` on a wire already given back.

## [9.3.1] - 2026-09-27

### Fixed

- **Over HTTP, a request that is not stateful no longer reaches the stateful
  context.** `sap-contextid` names the context a `LOCK` opens, and SAP routes any
  request that carries it into that context — session header or none. The wire
  sent the whole jar on every request, so a "stateless" `PUT` after a `LOCK` ran
  in the lock's context. Measured 2026-09-27 on one connection, a package locked,
  written and unlocked twice:
  - E19 (BASIS 816): the second `PUT` answered 400 PAK/058 "Package … is already
    locked" — the first save was still in that context's `CL_PACKAGE` buffer, and
    a delete on the same connection was refused the same way;
  - E98 (BASIS 756): every `PUT` answered 423 "Resource … is not locked (invalid
    lock handle)".

  With the cookie kept to the stateful requests, both systems wrote twice and
  deleted on the same connection. That is Eclipse ADT's split too: its trace
  shows one stateful session for `LOCK` and `UNLOCK` alone and every other
  request, the `PUT` included, outside it. The jar still holds the cookie, so
  the `UNLOCK` that follows reaches the context holding the lock.

  The cookie is filtered on the header as it finally goes out, not only on
  the jar: the connection's CSRF and 401 retries write the whole jar into the
  request's own `Cookie`, and a caller can spell that header in lower case.
  Either way, a non-stateful request does not carry the context.

### Changed

- **The session type is the wire's to express, not the connection's.**
  `setSessionType('stateful')` now marks each request `stateful: true` on
  `IAdtTransportRequest` instead of writing `x-sap-adt-sessiontype` into its
  headers.
  - `HttpTransport` adds `x-sap-adt-sessiontype: stateful` and `sap-contextid`
    to stateful requests only (overridable through `sessionTypeHeaders()`;
    `LegacyOnPremHttpTransport` sends no header, as before). The legacy wire
    decides stateful before it drops a header the caller wrote, so a caller
    that asks for the session that way — `AdtClassLegacy` — keeps its context
    cookie, and its `UNLOCK` still reaches the lock.
  - `RfcTransport` sends no session header, which is what Eclipse's JCo trace
    shows.

  A request whose caller wrote the header themselves is still treated as
  stateful.

  **What a consumer does:** nothing, through the connectors. A custom
  `IAdtTransport` reads `request.stateful` where it used to find the header.

## [9.3.0] - 2026-09-26

### Changed

- **The connection contract comes from `@mcp-abap-adt/interfaces-adt-connection`
  `^1.0.0`, and `@mcp-abap-adt/interfaces-adt` is no longer a dependency.** Every
  name this package takes from the contract — `IAbapConnection`,
  `IAbapRequestOptions`, `IAdtWireResponse`, `ISessionLifecycleAware`,
  `ICriticalSection`, `IRequestProfiling`, `ITimeoutConfig`, `ADT_SESSION_ERROR`
  — moved there unchanged in `interfaces-adt` 11.0.0. The object contracts that
  stayed behind released three majors in one day, and each one used to reach
  this package as a range to raise or a second copy of the contract in the tree;
  none of them touched a name this package uses. (One import, `IAdtResponse`,
  was never used and is gone.)

  **What a consumer does:** import the connection types from
  `@mcp-abap-adt/interfaces-adt-connection` instead of
  `@mcp-abap-adt/interfaces-adt`. The names and shapes are the same, so code that
  still imports them from `interfaces-adt` 10 keeps compiling against this
  release; it just carries that package for nothing.

## [9.2.2] - 2026-09-26

### Changed

- **`@mcp-abap-adt/interfaces-adt` `^10.0.0`, `-auth` `^2.0.1`, `-auth-sap`
  `^1.0.1`.** Neither major touches a symbol this package takes: `interfaces-adt`
  10 adds `analyse` to object contracts (the connection types are byte-identical
  to 9), and `interfaces-auth` 2 makes `AssertionContext.expectedInResponseTo`
  optional, which only an `IAssertionValidator` implementer sees. `-auth-sap`
  1.0.1 is the one that accepts `-auth` 2 — with 1.0.0 an install carried a
  second, private copy of `-auth` 1.x under it. No API changes.

## [9.2.1] - 2026-09-24

### Removed

- **The optional `kerberos` dependency, and the SPNEGO wrapper nothing called.**
  `KerberosAbapConnection` went in 6.0 (see `docs/MIGRATION-6.0.md#kerberos`);
  what it left behind — `src/auth/kerberosSpnego.ts` — was not exported and not
  reached from anywhere in the library, yet `optionalDependencies` still made
  every install build a native module, and pull the archived `prebuild-install`
  with it, for no code path. No API changes: nothing public named it. A
  consumer who imported `dist/auth/kerberosSpnego.js` by deep path was on a
  private file; `kerberos` itself is still on npm to call directly. Kerberos
  belongs on the credential axis as an `IAuthProvider`, added with a KDC to
  test it against.
- `docs/USAGE.md` described the single-leg SPNEGO limitation of a connection
  that no longer exists. It no longer does.

## [9.2.0] - 2026-09-24

### Changed

- **The contracts split again, and this package follows the names.**
  `@mcp-abap-adt/interfaces-adt@^9.0.0` (was `^8.0.0`), `-auth@^1.2.0` (was
  `^1.1.0`), `-network@^2.0.0` (was `^1.1.0`), `-utils@^1.1.0` (was `^1.0.0`),
  and **`@mcp-abap-adt/interfaces-auth-sap@^1.0.0` is new**.

  **This time the names moved, not just the ranges.** Of the 15 names this
  package takes from the ADT contract, six left it:

  | name | now in |
  |---|---|
  | `ISapConfig`, `SapAuthType`, `SapConnectionType`, `ICertificateMaterialLoader` | `interfaces-auth-sap` |
  | `ITokenRefresher`, `ITokenRefreshResult` | `interfaces-auth` |

  and one came the other way: **`ITimeoutConfig` is `interfaces-adt` now**,
  because `csrf` names an SAP operation rather than a transport primitive. The
  nine that stay are the connection contract itself — `IAbapConnection`,
  `IAbapRequestOptions`, `IAdtResponse`, `IAdtWireResponse`, `ICriticalSection`,
  `IRequestProfiling`, `ISessionLifecycleAware`, `ADT_SESSION_ERROR`,
  `AdtSessionErrorCode`. That is the criterion in the contract repository
  working: what this package takes from the ADT contract is ADT.

  17 files repointed. **Nothing this package exports changes shape**, and no
  name is renamed, so a consumer sees a dependency set with one more package in
  it and nothing else.

  Every range names the version the moved names actually land in. A range one
  major behind is what npm answers by silently nesting a second copy — this
  repository shipped 9.1.0 into a tree that held `interfaces-adt` 8 beside
  `adt-clients`' 9 for exactly that reason. Checked after installing, rather than
  assumed:

  ```
  find node_modules -path "*@mcp-abap-adt/interfaces-*/package.json"
  ```

  Five paths, all at the top level, and no `"link": true` in the lockfile.

- **Documentation, and `check:docs` found the first three.** Three snippets
  imported `ITokenRefresher` from `interfaces-adt` — `README.md` twice and
  `docs/MIGRATION-9.0.md` once — and the compiler behind `npm test` caught them
  before a reader could. Swept with them: the package tables in `README.md` and
  `docs/MIGRATION-9.0.md` (a new `-auth-sap` row, `ITimeoutConfig` moved to the
  `-adt` row, the token contracts to `-auth`), the install lines there and in
  `docs/INSTALLATION.md`, `docs/SCOPE.md`'s ownership table, and
  `docs/INDEX.md`'s one-line summary.

## [9.1.0] - 2026-09-23

### Changed

- **`@mcp-abap-adt/interfaces-adt@^8.0.0`** (was `^6.0.0`) and
  **`interfaces-network@^1.1.0`** (was `^1.0.0`).

  **Nothing this package imports moved or changed.** Of the 15 names it takes
  from the ADT contract, none is a header name and none is Cloud ALM — the two
  groups that left in 8.0.0 — and `IAdtWireResponse` keeps its name and shape,
  now extending `IHttpWireResponse` from `interfaces-network`, which this package
  already declared. 7.0.0's change was `source` leaving six object configs, and
  this package imports no config.

  **`interfaces-network` had to move with it**, and the reason is worth keeping:
  with `^1.0.0` declared here and `interfaces-adt@8` requiring `^1.1.0`, npm kept
  1.0.0 at the root and nested 1.1.0 beneath the ADT contract. Two physical
  copies of the same package, silently — which is the cost
  `docs/MIGRATION-9.0.md` describes and the reason this bump is explicit rather
  than left to a caret range.

  Checked rather than assumed, after installing:

  ```
  find node_modules -path "*@mcp-abap-adt/interfaces*/package.json"
  ```

  One copy of each of the four.

- `docs/MIGRATION-9.0.md` said in the present tense that the umbrella decides
  which contract version a consumer gets, and that `interfaces-adt` has majors 1
  through 6. The umbrella — `@mcp-abap-adt/interfaces` — was deleted in its
  52.0.0, for exactly the cost that paragraph describes. It says so now.

## [9.0.0] - 2026-09-23

**The contracts split, and this package follows them rather than the shim left
behind.** `@mcp-abap-adt/interfaces` became an umbrella whose every export is
marked `@deprecated`, re-exporting four packages that now hold the contracts.
Building against the umbrella still works and says so in every editor; it is a
bridge, and this package has crossed it. No API here changed.

### Changed

- **BREAKING** — the dependency on `@mcp-abap-adt/interfaces` is gone, replaced
  by `@mcp-abap-adt/interfaces-adt`, `-auth`, `-network` and `-utils`. Every
  contract import in `src/` names the package the contract lives in. Nothing was
  renamed and no signature moved, so a consumer using only this package's own
  exports changes nothing; a consumer that imported contract types through the
  umbrella now installs the packages it names. See
  [`docs/MIGRATION-9.0.md`](docs/MIGRATION-9.0.md).

  Not because a re-export loses anything — it does not: through the umbrella
  and directly, `IAuthProvider` is the same type. The umbrella decides which
  VERSION of each contract package a tree gets, since it carries its own ranges
  (`interfaces-adt: ^6.0.0`, and so on). A consumer naming a contract package
  directly outside those ranges gets two physical copies — `interfaces-adt` has
  published majors 1 through 6, so `@4` plus the umbrella puts 4 at the root and
  6 beneath it. Harmless wherever the shapes agree, because TypeScript is
  structural; a type error at the package boundary, far from the skew that
  caused it, wherever they do not. Depending directly makes the version this
  package's decision and lets `npm ls` answer for it. And every export on the
  umbrella is `@deprecated`, so building on it hands the timing of a breaking
  change to someone else.

- `IWebSocketCloseInfo`, `IWebSocketConnectOptions`, `IWebSocketMessageEnvelope`,
  `IWebSocketMessageHandler` and `IWebSocketTransport` are re-exported from
  `@mcp-abap-adt/interfaces-network` instead of the umbrella. Same names, same
  shapes, so an importer of this package's own exports sees no difference.

### Fixed

- `scripts/check-docs.mjs` exempted the whole `@mcp-abap-adt/` scope from the
  "stands on a package this repo does not install" question, which was true
  while the scope meant one umbrella this package depended on. After the split
  it made a historical migration note — correct about the import a 6.x consumer
  wrote — fail the build. The exemption is now this package alone.

- `scripts/check-docs.mjs` built a page's vocabulary from every fence on the
  page regardless of position, so a fence at the BOTTOM could answer for a
  genuinely undefined name at the top and the check would pass. The comment at
  the point of use states the model — "a page is read top to bottom, so a later
  fence may lean on a name an earlier one established" — and the code now
  follows it: a fence sees only what the fences above it bound. Measured: a
  fence using `zzzProbeName` above the fence that binds it passed silently
  before and is reported now.

  Skipped fences count toward that vocabulary. One skipped because it stands on
  a package this repo does not install still taught the reader a name, and this
  is what lets `docs/MIGRATION-6.0.md` keep showing the import a 6.x consumer
  wrote.

  The same violation sat one rung lower, where it reached the compiler rather
  than the filter over its output: the imports lent to a fence that shows none
  were hoisted from the WHOLE page, so a later fence's import typed an earlier
  fence. A continuation now borrows only from the fences above it. Measured on
  a name the page does not otherwise bind: a fence calling
  `new SamlAuthProvider(...)` placed above the only fence importing it compiled
  clean before and is reported now.

### Documentation

- `docs/MIGRATION-9.0.md` (new): which package each contract moved to, what a
  consumer does, and why staying on the deprecated umbrella is a bridge rather
  than a destination.
- `README.md`, `docs/USAGE.md`, `docs/SCOPE.md` and
  `docs/STATEFUL_SESSION_GUIDE.md` name the package each contract is now in.
  Historical migration notes are left alone: they describe the import that was
  correct for the release they document.
- `README.md` links the 7.0/8.0 migration note, which 8.0.1 added to
  `docs/INDEX.md` and said it had added to both.
- `README.md` and `docs/INSTALLATION.md` say what to install. Until now the
  contract packages arrived transitively through the umbrella, so no page had
  to mention them; a consumer following the installation guide and naming
  `IAuthProvider` in their own signature would have found nothing there.
- `README.md` names the four contract packages under External Dependencies, and
  what this package takes from each.
- `CLAUDE.md` said `IAuthProvider` comes from `@mcp-abap-adt/interfaces` and
  that external dependencies are reached "through interfaces from
  `@mcp-abap-adt/interfaces`". Both were true before the split and are the
  instructions an agent working in this repository reads first.

## [8.1.0] - 2026-09-21

**The RFC wire can be asked for its payload, and what it logs is safe to
paste.** `RFC → METHOD URI` did not show a body that goes missing or gets
mis-serialised before it reaches `SADT_REST_RFC_ENDPOINT`. Nothing existing
changes: the channel is off until asked for.

### Added

- `RfcTransport` can be asked to log the wire: a third constructor argument
  `{ logWire?, maxLoggedBodyChars? }`, off by default, adds the request header
  fields, the request body and the response body to the debug channel. This is
  what shows a payload that was mis-serialised before it reached
  `SADT_REST_RFC_ENDPOINT`. Credential header values (`Authorization`, any
  `Cookie`, anything matching `token`, `secret`, `password`, `credential` or an
  API key) are replaced with `[redacted]` — the names are kept — and a body is
  clipped at `maxLoggedBodyChars`, 2000 by default — `0` logs the size alone,
  `Infinity` asks for the whole body, and a negative or `NaN` ceiling falls
  back to the default rather than throwing. Bodies are not redacted, only
  clipped.

  It is a flag rather than something inferred from the presence of a logger
  because `ILogger` carries no level predicate: `logger?.debug()` cannot tell
  an enabled debug channel from one that discards, so without the flag every
  caller passing a logger would build a copy of every body on the wire and
  throw it away. `HttpTransport` logs no bodies at any setting.

## [8.0.1] - 2026-09-08

**Documentation only — 7.0.0 and 8.0.0 shipped without their migration note.**

Both majors are already on npm, and `docs/` travels in the tarball, so the
installed package described the pre-7.0.0 connection: no request id, no
profiling, no `flushGoodbye`, and no word on what a consumer on 6.x must
change. This release carries the documentation those two releases owed and
changes no code.

### Documentation

- `docs/MIGRATION-8.0.md` (new): what a consumer on 6.x does about the
  `IAdtWireResponse` return of `makeAdtRequest`, the capability atoms the
  class now declares, and the two headers every request now carries.
- `docs/STATEFUL_SESSION_GUIDE.md`: the session type is the connection's —
  `x-sap-adt-sessiontype: stateful` is added by the transport, not by a
  caller's headers — and `flushGoodbye` is how a caller waits for the
  goodbye.
- `README.md` and `docs/INDEX.md` point at both.

## [8.0.0] - 2026-09-08

**A consumer holding the contract can now do what the connection could always do.**

### Changed

- **BREAKING: onto `@mcp-abap-adt/interfaces@^39.0.0`**, from `^21.0.0`.
  Seventeen majors, and the whole of it was eight compiler errors in one file.

  - `makeAdtRequest` returns `IAdtWireResponse<T, D>`, not `IAdtResponse<T, D>`.
    The two parted company when `IAdtResponse` became the result-or-failure
    union a *member* answers, with `E extends IAdtError`; a connection answers
    the raw HTTP shape, which is what `IAdtWireResponse` is. Six occurrences,
    all of them the same rename — no behaviour moved.
  - `isNetworkError` is this package's own again, in `src/utils/networkErrors.ts`.
    `@mcp-abap-adt/interfaces` published it until 29.0.0, when that package
    stopped emitting code: it holds types, interfaces and constants, and a
    predicate is none of those. `NETWORK_ERROR_CODES` is still imported from
    there — the codes are a constant, the judgement is not.

### Added

- **`flushGoodbye(timeoutMs?)`** — waits for the goodbye `disconnect()`
  dispatched, within a budget.

  `disconnect()` sends the logoff and does not await it, deliberately: a goodbye
  carries no request timeout, and a server that never answers must not hold a
  teardown open. That is right for a teardown and wrong for a reconnect —
  `disconnect()` then `connect()` opens the next session while the previous
  one's goodbye is still being assembled, and the server keeps both.

  Measured on E19 through `@mcp-abap-adt/adt-clients`, whose harness recycled
  the session after each test: a new ABAP session every one to two seconds for a
  whole run, none released, each living to its own thirty-minute idle timeout.

  The budget bounds the waiting, not the overlap: finishes in time and there is
  none, does not and the caller proceeds while the goodbye stays outstanding.

- **The connection declares the atoms it honours**: `ICriticalSection`,
  `IRequestProfiling` and — through 39.0.0's addition to
  `ISessionLifecycleAware` — `flushGoodbye`.

  All four methods already existed here. What changed is that a consumer can
  reach them: `AbapConnection` is `IAbapConnection`, so until now
  `beginCriticalSection()`, `setProfilingRequest()` and `flushGoodbye()` were
  reachable only by casting to the concrete class, which is the thing the
  contracts package exists to make unnecessary.

  A test narrows a connection to each atom from the base contract and calls
  through it. Worth saying what that does and does not check: TypeScript is
  structural, so removing an atom from the `implements` list changes nothing —
  the class still has the methods. What the clause buys is the compiler
  checking the class against the contract: removing `beginCriticalSection`
  itself is `TS2420`, which is the failure worth having.


## [7.0.0] - 2026-09-08

**Headers that belong to the request stop belonging to the session.**

Nothing in the type surface changed: no signature narrowed, `IAbapConnection` is
untouched, and code built against 6.x compiles unchanged. The major is for the
wire — every request now looks different in an SAP trace, and on cloud it says
something about the session it did not say before. A system that reacts badly to
either should be findable by version rather than by reading a trace.

### Changed

- **BREAKING: `sap-adt-request-id` goes out on every request**, not only inside
  the stateful branch, and `X-sap-adt-profiling` comes from a settable default
  rather than a literal.

  Only `x-sap-adt-sessiontype` ever belonged in that branch. A request id
  identifies the **request**, and asking the server to report its own processing
  time is not a property of the session either. It stayed invisible while every
  write happened inside a lock window — the window was stateful, so the writes
  carried all three — and `@mcp-abap-adt/adt-clients` has since narrowed
  stateful to the `LOCK` and the `UNLOCK`, at which point the writes silently
  lost two headers.

  Eclipse sends both on everything. From an ADT 3.60.0 trace on E19, a stateless
  source `PUT` carries `sap-adt-request-id` and `X-sap-adt-profiling` and no
  session type at all. Measured on a BTP trial after the narrowing: of 792
  requests in a full run, 99 carried a request id and **693 — 87.5% — carried
  neither**.

  Both are **defaults, not overrides**: a caller who names either in
  `options.headers` keeps it, matched without case. `adt-clients` passes its own
  id to `getDiscovery({ requestId })` so the id it logs is the id on the wire,
  and a profiler run asks for something other than `server-time`.

- **BREAKING (cloud): `x-sap-security-session: use` on every request**, once a
  session exists.

  ABAP Cloud issues its session as a resource asked for at
  `/sap/bc/adt/core/http/sessions`, and this wire said the header exactly twice
  in a session's life — `create` to open one, `use` on the `DELETE` that ends
  it. Eclipse names it on everything in between. Measured from ADT 3.60.3
  against a BTP trial: a plain `GET …/businessservices/odatav4/ZAC_SRVB01` and a
  `POST …/unpublishjobs`, a read and a write, both stateless, both saying `use`
  beside `saplb: appserver-dgm9s` and `saplb-options: REDISPATCH_ON_SHUTDOWN`.

  That pair works together on a load-balanced landscape: here is the server, and
  use the session that lives on it. In one full run against the same trial the
  responses named two different application servers — `appserver-dgm9s` 501
  times and `appserver-8q4vl` 290 — so which one answers is not a constant, and
  the session is not on both.

  **On-prem is deliberately unchanged**: its session arrives with the logon,
  there is no trace of Eclipse sending this there, and adding it would be a
  guess wearing a measurement's clothes.

### Added

- `setProfilingRequest(what: string | null)` / `getProfilingRequest()` — the
  connection-wide `X-sap-adt-profiling` default, `null` to ask nothing.
  `'server-time'` is what Eclipse asks for and stays the default. Nothing in
  this package reads the answer back, which is an argument for being able to
  turn it off rather than for switching it off: an investigation does read it,
  and one settled this week that the unit is microseconds — a trial's unpublish
  job answered `server-time=132512547` on a request that takes ~133 s.

  **On the concrete class, not yet on the contract.** `AbapConnection` is
  `IAbapConnection`, so a consumer holding the contract reaches these only by
  casting. `@mcp-abap-adt/interfaces@38.1.0` publishes `IRequestProfiling`
  (and `ICriticalSection`, for the section this package already has) as
  capability atoms for exactly this — but this package is on `^21.0.0`, and
  declaring them means moving seventeen majors, which is its own piece of work
  and not this one. Until then the per-request route is the contract-level one:
  `X-sap-adt-profiling` in `options.headers` is honoured and never overwritten.


## [6.1.0] - 2026-09-03

### Licence

- **This package is now `LGPL-3.0-only`.** It was MIT up to and including 6.0.1, and
  those versions stay MIT — a licence change is not retroactive, and anyone
  already using 6.0.1 under MIT keeps that grant for 6.0.1.

  The library licence of the GNU family, chosen for what it does *not* ask:
  linking it into your own program — importing it, as every consumer of an npm
  package does — does not put your program under the LGPL. What it asks is that
  changes to this library stay free and that your users can substitute their own
  build of it.

  Both texts ship in the package: `LICENSE` is the LGPL, `COPYING` is the GPL it
  is written on top of. The LGPL is a set of additional permissions over the GPL,
  so it cannot be read without both.

  Copyright © 2025–2026 Oleksii Kyslytsia.


## [6.0.1] - 2026-08-25

### Removed

- **`express` is no longer a dependency.** It was a runtime dependency for one
  thing: the localhost server in `bin/sap-abap-auth.js` that catches the OAuth2
  redirect. The library never touched it, and that file already imported
  `node:http`. Rewritten on `node:http`, which sheds 5.6MB of `node_modules` and
  the transitive tree the Dependabot bumps kept arriving for — `qs`,
  `body-parser` and `follow-redirects` were all express's.

  Two things express was doing implicitly are now stated: a request is the
  redirect only when it is a `GET` for `/callback`, so a browser fetching
  `/favicon.ico` no longer reaches the handler waiting for an authorization
  code; and the success page declares `text/html`, which `res.send()` used to
  infer. Exercised as a server: `200` with the page, `400` without a code, `404`
  for anything else including a `POST`.

  Runtime dependencies are now `@mcp-abap-adt/interfaces`, `axios`, `commander`
  and `open`. The end-to-end flow was measured against the BTP trial — see
  *Verified* below.

### Changed

- **The browser wait is the caller's to set.** `bin/sap-abap-auth.js` waited a
  fixed five minutes for the redirect, and a real BTP login does not fit in it —
  the identity provider, a password manager and whatever second factor the
  tenant asks for all happen before the redirect is issued. Measured twice, and
  both times the window closed first; the browser then had nowhere to redirect
  to, which reads as the authentication having failed rather than as a timeout.

  `--timeout <minutes>`, or `SAP_AUTH_TIMEOUT_MS` for a script that would rather
  not pass an argument, with the flag winning when both are given. Anything that
  is not a positive number is refused by name rather than silently becoming a
  default. **The default is now fifteen minutes**, which covered the login this
  was measured against with room to spare and still bounds an abandoned run.

### Verified

- **The whole chain, end to end**: `bin/sap-abap-auth.js auth` → browser
  authorization against the tenant's UAA → redirect to `localhost:3001/callback`
  → code exchanged for a token → `.env` written with `SAP_JWT_TOKEN`,
  `SAP_REFRESH_TOKEN` and the UAA fields.

- Each seam the express removal touched, measured on the real handler rather
  than a stand-in: `GET /favicon.ico` answers `404` and does not reach the
  handler waiting for a code — routing express used to do; `GET /callback` with
  no code answers `400`; the success page comes back
  `200 text/html; charset=utf-8`, the Content-Type `res.send()` used to infer
  and `node:http` will not.

- **The issued token then drove this library** against the trial:
  `AdtCloudConnector` with `CloudHttpTransport` connected, took a session
  (`SAP_SESSIONID_TRL_100`), answered a `GET /sap/bc/adt/discovery` with `200`
  and 444826 bytes of XML, and `disconnect()` left `isConnected()` false.

### Fixed

- **The live RFC suite skips a wire the machine did not install.** It asked for
  four environment variables and nothing else, so a checkout with an env file
  and no SAP NW RFC SDK ran the suite anyway and went eleven tests red, all on
  `@mcp-abap-adt/sap-rfc-lite is not available`. The dependency is `optional` —
  `npm ci` leaves it out WITHOUT failing, which is what optional means — so
  nothing warns and the next run is red for a reason unrelated to the change
  under test.

  Nothing here is configured at build time the way a C package is: the installed
  optional dependency IS the choice of wire, made at install and readable only
  at runtime. `canRun()` now reads it with `require.resolve`, asking whether the
  wire could be taken rather than loading a native addon to find out. Measured
  in both states: SDK hidden — 11 skipped, 2 passed, green; SDK present — 13
  passed.

- `RfcTransport` says why it ignores `request.timeout`. No behaviour change: the
  file contained no occurrence of the word, and that silence read as an
  oversight. It is deliberate — the SDK exposes no cancel, its per-call
  `timeout` is parsed into a commented-out branch, and an abandoned call still
  holds the conversation, so the next one would queue behind a call nobody is
  waiting for. A deadline that reports failure while the wire stays busy is
  worse than none, because the error reads as "safe to retry" when it is not.
  The server bounds the call at `rdisp/max_wprun_time`.

## [6.0.0] - 2026-08-24

The wire owns what is the wire's, and the factory and per-credential classes are
gone. See [Migration to 6.0](./docs/MIGRATION-6.0.md).

### Added — tooling

- **CI.** Until this release the only workflow ran on a tag, and `Release` went
  from build straight to `npm pack` — so nothing ran the gate before a merge,
  and the artifact a tag published had been tested nowhere but on a laptop.
  `ci.yml` runs `lint:check`, `build`, `jest --no-cache`, `check:docs` and
  `check:pack` on push and pull request, across ubuntu and windows on Node 18
  and 20. Windows is in the matrix because npm is `npm.cmd` there and Node will
  not execute a `.cmd` without a shell. `release.yml` runs the same three checks
  between build and pack, so a tag is not a route around them.

- **`check:pack`** — inspects `npm pack --dry-run --json` and refuses a tarball
  carrying a test file, a `.tsbuildinfo`, a `.ts` source, an env file or an
  npmrc. Both defects it was written for had already shipped once:
  `dist/__tests__/` and 120KB of compiler bookkeeping, neither visible from
  `files`, because it is the compiler that decides what `dist` holds.

- **`typecheck:scripts`** — `scripts/*.ts` were checked by nothing, which is how
  three live verification scripts came to sit on a constructor signature two
  releases old.

### Changed — packaging

- 111 files / 182KB → 95 / 147KB. Test helpers and the compiler's incremental
  state no longer ship.

### Added

- **The transport axis is complete and public.** `IAdtTransport` now covers
  everything true of a wire — carrying a request, addressing it, establishing
  itself, and whatever session state it keeps — and both ends are objects:
  `HttpTransport` and `RfcTransport`. `IAdtEstablishContext`, `IRfcConversation`
  and `RfcConnectionParams` are exported, so a caller handed a seam can name it.

- **`rfcConversationFrom(config)`** — the front door to the RFC wire. Derives
  `ashost` from the url and `sysnr` from the HTTP port (`80XX` → `XX`, with
  `SAP_SYSNR` overriding), and loads the SAP NW RFC SDK only when a conversation
  opens, so a machine without it fails at `connect()` rather than at
  construction.

- **`RfcTransport` supplies a default `Accept`.** axios adds one over HTTP and
  nobody had noticed; ADT refuses a request without it with
  `400 ExceptionResourceBadRequest: Accept header missing`.

### Changed

- **The on-prem connector works over RFC.** It did not, at all. Measured against
  a real system, three blockers stood one behind the other, all of them HTTP
  assumptions in the class every connector shares: the CSRF fetch handed
  `SADT_REST_RFC_ENDPOINT` an absolute URL and dumped it with
  `STRING_OFFSET_TOO_LARGE`; that endpoint returns no `x-csrf-token` however it
  is asked, so the exchange could not succeed; and the session fingerprint was a
  scan for a `SAP_SESSIONID` cookie, so a wire that issues none read as a
  connection the server had opened no session for.

  The base class did not merely check for cookies — it DEFINED a session as one.

- **`AbstractAbapConnection` keeps the lifecycle and nothing else** (1989 → ~1620
  lines): the transition queue, teardown epochs, session generations, critical
  sections, stale-request fencing, 401 classification, the identity policy, and
  the promise that `disconnect()` settles. Cookies, the cookie jar, the CSRF
  exchange, affinity headers, axios and addressing all moved to the wire that
  has them. There is no `if (transport is rfc)` anywhere.

- **A credential refused surfaces** rather than being renewed behind the caller —
  on `connect()` and on the request path alike. Renewal is the provider's, and it
  happens on an expiry the provider can see, on every call that asks for a header.
  See *Removed*, below: nothing here answers a 401 any more.

### Changed — BREAKING

- **The base classes ask nothing.** `AbstractAbapConnection` and
  `CredentialAbapConnection` contain no config-driven conditional, no optional-member
  call, and no dispatch on a type or a shape. What a collaborator can do is stated by
  its type, not discovered at runtime:

  - `IAdtTransport.open()` / `close()` are required — a wire with nothing to open
    writes an empty method, which is true of it;
  - `IAuthProvider.prepare()`, `cookies()` and `transportMaterial()` are required for
    the same reason (needs `@mcp-abap-adt/interfaces` 20.0.0);
  - `establish()` is the transport's, and the connection delegates to it without
    asking anything first. The credential contributes a header, cookies and TLS
    material; earning a CSRF token is the wire's work, because the wire is what
    holds the session the token is bound to (needs `@mcp-abap-adt/interfaces`
    21.0.0, where the two credential atoms leave the contract — nothing
    implemented them);
  - `skipSessionType` is gone: it described BASIS 7.40, and a deployment is a wire, so
    it is `LegacyOnPremHttpTransport`;
  - whether a session exists is `IAdtTransport.sessionEstablished()` — a verdict each
    wire gives about itself, instead of the connection reading a fingerprint and a flag
    and deciding for all of them at once.

  A credential you wrote gains three usually-empty members; see
  [the migration guide](./docs/MIGRATION-6.0.md#writing-your-own-credential).

### Removed

- **The connection no longer answers a `401` for you.** It called `renew()` on the
  credential, compared the header against the previous one, and rebuilt the session
  if it had changed — a credential lifetime managed from inside the connection.
  Renewal on an expiry the provider can SEE still happens, inside
  `authorizationHeader()`, which is asked per request; the other case — a token the
  provider still believes in and the server refuses — is a judgement made with what
  the caller knows, so the refusal surfaces. A refused credential is not a lost
  session, so the connection stays usable. `TokenAuthProvider` declares
  `IRenewableCredential` (interfaces 19.0.0), which is what a consumer narrows to
  before calling `renew()` itself.

- **`disconnect({ deadlineMs })`** takes no arguments, and `SAP_RELEASE_DEADLINE_MS`
  is gone with it. The parameter bounded a wait for the goodbye to be *answered*,
  and the method does not act on that answer: it tells the server the session is
  finished, and whether and when the session is freed is the server's affair. The
  default was already `0`. Waiting bought a caller nothing while being the one
  thing that could make a teardown unbounded — the goodbye carries no request
  timeout by design, so a server that never answered would have held the teardown
  for the whole deadline. Needs `@mcp-abap-adt/interfaces` 18.0.0, where the
  parameter leaves the contract. Verified against a live BTP trial before the
  contract moved: `disconnect()` returned in 1 ms and the goodbye still went out.

- **`SessionStrategy`** and its two implementations. A session mechanism only some
  wires have, described from inside the class every wire shares and driven by the
  connection — a second wire abstraction beside `IAdtTransport`. It is the
  transport's `open()`/`close()` now, which is also what made `connect()` possible
  over RFC at all.

- **`createAbapConnection()`** and the connection classes it built:
  `BaseAbapConnection` (`OnPremAbapConnection`), `JwtAbapConnection`
  (`CloudAbapConnection`), `SamlAbapConnection`, `CertificateAbapConnection`,
  `KerberosAbapConnection`, `RfcAbapConnection` — 1597 lines. Take a connector,
  hand it a credential, and hand it a transport — which has no default, because
  which wire you are on is not something to guess.

- `adaptTransport()`, which dressed a transport in an axios shape so six call
  sites did not have to be rewritten. They were rewritten.

- `connectionType: 'rfc'` as a way to reach the RFC wire. The wire is an
  argument now.

  **Kerberos has no direct replacement.** It was single-leg only and untested
  against a live KDC (#35); a `KerberosAuthProvider` belongs on the credential
  axis and should be added with a system to test it against.

### Fixed

- Credential cookies are merged into the establishing request rather than
  overwritten by the wire's own — a SAML session IS that cookie, and replacing
  it sent the exchange out unauthenticated.
- The CSRF fallback endpoint is tried only when the primary answers 404. A host
  that is not answering will not answer a different path, and asking doubled the
  wait before the real error surfaced.
- A CSRF token arriving on a refused response (405, or any refusal carrying the
  header) is kept instead of thrown away by the retry.

## [5.0.0] - 2026-08-21

A connection now says which system it is, closes what it opens, and is handed its
credential instead of being one. See [Migration to 5.0](./docs/MIGRATION-5.0.md).

### Added

- **`AdtOnPremConnector` and `AdtCloudConnector`.** The class you take states which SYSTEM you
  are dialling; the auth provider states how you authenticate there. The two are independent, and
  both were reachable combinations that the old shape got wrong: a communication user against
  ABAP Cloud, and a bearer token against an on-prem system.

  Nothing is detected. `/sap/bc/adt/core/http/sessions` answers on **on-prem too**, publishing
  both the session resource and the ICF logoff in one document, and its `DELETE` there leaves the
  session listed while the logoff removes it — a probe would have chosen the mechanism that
  releases nothing.

- **Auth providers** — `BasicAuthProvider`, `TokenAuthProvider`, `SamlAuthProvider`,
  `CertificateAuthProvider` — and `IAuthProvider`, the contract they satisfy. A token provider
  renews on its own, so nothing is cached here: the header is asked for per request, and on a
  `401` the provider is told its answer was refused (`refreshToken()`) before being asked again.

- **`createAbapConnection(..., { system })`** builds the connector you name, with a provider from
  the config. Without it, the old choice by `authType`, warned about once per call.

- **`disconnect({ deadlineMs })`** — the parameter `ISessionLifecycleAware` published and nothing
  implemented. It bounds the **wait**, never the request: handed to axios it would abort the
  socket and cancel the release it was waiting for.

### Changed — BREAKING

- **`connect()` fails when the server opened no session**, where it used to warn and hand the
  connection back. A lock is held by the ABAP session, so a connection without one can read but
  can hold nothing, and the failure surfaced a request later as `400 Session not found` with the
  object half-edited. Verified rather than inferred: a connection that received no
  `SAP_SESSIONID` is listed in the server's session list as nothing at all.

- **`disconnect()` makes a network call**, telling the server the session is finished. It does
  not wait by default — `SAP_RELEASE_DEADLINE_MS` is `0` — because waiting is for steps whose
  successor needs the server to have caught up, and a teardown has none. Requests still in flight
  are running on the session being released and will start failing; that is the caller having
  asked to disconnect.

- **The five auth connection classes are deprecated** and keep working.

### Removed — BREAKING

- **`reset()`**, from `AbstractAbapConnection` and `RfcAbapConnection`. There is no local-only
  discard because there is no local-only session: it lives on the server, and dropping the cookie
  leaves it there. `await disconnect()`, then `connect()` again.

### Fixed

- **Requests stay on the server the session lives on.** A session belongs to one application
  server, so on a multi-node system a request landing elsewhere gets a different session and any
  lock held on the first dies — no inactivity, nobody at fault. `sap-adt-saplb` is asked for and
  sent back, as Eclipse does.

- **A late `401` no longer tears down a healthy session.** The comparison is bound to the session
  the request went out on, so a refusal answered by a session that has since been replaced is
  retried rather than acted on.

- **A credential that is cookies reaches the wire.** A SAML provider's cookies are part of the
  contract and merged with the session jar rather than written over by it — one says who we are,
  the other which session we are in.

- **A session opened before a failed `connect()` is not abandoned**, and the logoff does not cut
  a lock chain held open with `beginCriticalSection()`.

### Measured

- 25 connects in a row on-prem: **24-25** given a session with the logoff, **2** without.
- The server's session list shows the row appear at the second of the call, and go on
  `disconnect()`; without one it would sit for 30 more minutes.
- The timeout is **idle-based**: 45 small requests a minute apart held one session straight
  through a 30-minute window, identity unchanged. There is no keepalive timer here on purpose.
- Cloud: `AdtCloudConnector` with a token provider — session opened through ADT, three stateful
  requests holding it, closed by `DELETE` on the address the server published.

### Fixed

- **Every session of a reconnect cycle is released, not only the first.** A release already on
  its way was treated as "the release still owed" whoever it belonged to, so an in-flight logoff
  for a previous session suppressed the current one's entirely: `connect → disconnect → connect →
  disconnect` sent **one** logoff and left the second session open. Not an edge case — the
  default deadline is `0`, so `disconnect()` does not wait for the logoff and a release is
  routinely still in flight when the next `connect()` happens, which made this the normal path on
  any server that does not answer instantly. Releases are now keyed by the session they belong
  to, and both completion handlers clear by that key, so a late answer about one session cannot
  discard what is owed for another. Sessions still owed are kept as a set rather than one slot,
  because more than one can be outstanding and the older was being overwritten.

### Removed — BREAKING

- **`reset()` is gone**, from `AbstractAbapConnection` and `RfcAbapConnection`. There is no
  local-only discard, because there is no local-only session: the session lives on the server,
  and dropping the cookie leaves it there. The lifecycle is `connect()` / `disconnect()`,
  repeatable, and both say what they do to the server.

  It carried nothing `disconnect()` lacks — it cleared the fingerprint at the start of teardown
  rather than at its end, did not join the transition tail, and returned `void`. That last one
  is the point: a teardown that reports nothing cannot tell the caller whether the session was
  released, which is the whole subject of this release.

  No callers outside tests, and it is in neither `IAbapConnection` nor `ISessionLifecycleAware`,
  so consumers programming against the published contracts are unaffected. `RfcAbapConnection`
  keeps `close()`, which is its own teardown and always was.

  **Migration:** `conn.reset()` → `await conn.disconnect()`, and `connect()` again to carry on —
  the connection is reusable. A caller that does not want to wait simply does not `await` it,
  which is what `reset()` was really used for.

### Fixed

- **`disconnect()` tells the server the session is done, not only the client.** Dropping the cookie
  left the ABAP session alive until its own timeout — default `http/security_session_timeout`,
  1800 s — so a process that connects repeatedly left one behind every time. Measured on S/4HANA
  on-prem: 25 connects in a row with the logoff, 24–25 of them were given a session; without it,
  2. The server-side view is unambiguous — SM04 showed 25 HTTP sessions for the same user, one per
  `connect()`, each holding ~12.8 MB, all of them opened by `P=/sap/bc/adt/discovery`, which is the
  establishing call.

  The logoff says the session is no longer needed; **when the server reclaims it is the
  server's business** — possibly not until the next `connect()` asks for one — and nothing
  here waits on that or depends on it. So `disconnect()` **does not wait by default**:
  waiting is for steps whose successor needs the server to have caught up, and a teardown
  has no successor. A caller that wants a bounded wait passes it —
  `disconnect({ deadlineMs })`, the parameter `ISessionLifecycleAware` has published all
  along and which nothing implemented; the default comes from `SAP_RELEASE_DEADLINE_MS`,
  which is `0`.

  **The deadline bounds the wait, never the request.** When it expires the waiting stops and
  the logoff carries on to the server — the contract's word is *detach*. Handed to axios as a
  request timeout instead, it would abort the socket and cancel the very release it was waiting
  for: `deadlineMs: 200` against a server answering in 500 ms left the session open, and the
  default of `0` was more reliable than any small positive value.

  **Each caller waits its own deadline.** Concurrent disconnects join one transition and share
  its promise, so a wait placed inside it was the first caller's wait imposed on everyone — a
  caller passing `0` sat through another's 30-second budget, the one guarantee the parameter
  exists to make. The transition now carries only what must happen once: dispatching the logoff
  and clearing the local state.

  **A repeat call finishes what is still owed**, as `ISessionLifecycleAware` promises. It could
  not: `clearSessionState()` drops the cookies, so a second call found nothing to send and the
  session lived out its 1800 s. The cookies of an incomplete release are kept aside for exactly
  that retry and dropped as soon as one succeeds; a release already on its way is joined rather
  than duplicated.

  **The logoff does not cut a lock chain in flight.** It ends the session that chain is running
  on, so a consumer's `finally` firing on shutdown mid-unlock would leave the object locked and
  inactive — the damage this release exists to prevent, caused by the release itself.
  `beginCriticalSection()` is honoured here as it already is for timeouts: the local teardown
  still happens, the session is recorded as still owed, and calling `disconnect()` again once
  the chain has finished releases it.

- **A malformed `SAP_RELEASE_DEADLINE_MS` is refused at construction, not at teardown.** It
  reached `parseInt`, came out `NaN`, and threw from **every** `disconnect()` in the process —
  blaming a `deadlineMs` argument nobody had passed. It is a startup fault: the same on every
  call, not the caller's argument, and worth refusing a connection over. `Number()` rather than
  `parseInt()`, which read `"5s"` as `5` and travelled on as a silently wrong bound.

  And `disconnect()` no longer throws at all, which is what it and the interface both promise.
  Its place is a `finally` — a connection that was connected must be disconnected — and an
  exception raised there replaces the error that sent the caller into it. A nonsense per-call
  `deadlineMs` is reported and the default used instead.

  It surfaces as anything but a session problem: once the server stops issuing sessions it still
  authenticates every request, so stateless reads and writes keep working and only the
  lock-bound write fails — `200` for the LOCK, a handle, then `400 Session not found` on the next
  request and a half-edited object.

  ICF rather than ADT because ADT publishes no session-close: its discovery document lists none on
  any reachable system — on-prem, cloud, or legacy — and the ADT logon is the discovery call
  itself. Best effort and never throwing: `disconnect()` must always settle, and a session we
  could not close beats a teardown that hangs.

  How many sessions a system tolerates is the server's business and is not guessed at here. Using
  few connections, and reusing them, stays the consumer's decision.

- **A connection the server gave no session now warns.** `sessionFingerprint()` tracks
  `SAP_SESSIONID*` only, so a server that issued none leaves it empty — and an empty fingerprint
  can never be classified `replaced`: `observe()` returns `established` or `unchanged` forever,
  `applyIdentityPolicy()` never fires, `getSessionIdentity()` names nothing. Refusing to connect
  would be the honest answer and is deliberately not done yet: whether cloud ABAP issues this
  cookie is unverified, and a rule that wrong would break every cloud consumer to fix an on-prem
  fault.

### Documentation

- **The guides stop recommending `reset()`**, which this release removes. `USAGE.md` had a
  runnable `connection.reset()` under *Connection Reset*, `STATEFUL_SESSION_GUIDE.md` offered it
  as the remedy for CSRF errors, and `MIGRATION-2.0.md` described its teardown — anyone following
  them got `connection.reset is not a function`. They now say what replaces it and why: starting
  over means telling the server, and dropping a cookie does not.
- A doc block left dangling by the same removal had `close()` in `RfcAbapConnection` documented as
  "Reset the connection … Provides interface compatibility with HTTP connections" — an API that no
  longer exists.

### Tests

- The stub in `sessionComposition.test.ts` answered every route instantly, `/sap/bc/adt/slow`
  included, so *does not wait for an in-flight request* held whenever `disconnect()` performed no
  I/O rather than because the teardown declined to wait. That route now takes 300 ms and the test
  asserts what its name says.
- `sessionTeardown.test.ts` covers the teardown contract from the caller's side: the logoff goes
  out with the session cookies and without a request timeout at any budget; it is detached rather
  than aborted when a deadline expires; a failing logoff still disconnects; a repeat call re-sends
  what is owed and sends nothing once it succeeded; two concurrent disconnects share one logoff
  and keep separate deadlines; a critical section defers it; and a malformed
  `SAP_RELEASE_DEADLINE_MS` refuses construction.

### Fixed

- **`disconnect()` releases the session this connection holds, and nothing else.** What grew
  around that sentence — a map of owed sessions, a map of releases in flight, an attempt counter,
  a give-up rule, a retry across reconnects, and the waiting rules to go with them — is gone. Four
  review rounds found a defect in each round's own fix, every one of them in that machinery, and
  none of it was needed: **a connection holds one session**. `connect()` opens it, `disconnect()`
  closes it, a repeat `connect()` is a NEW session with a new `SAP_SESSIONID`, and an earlier
  session is not this connection's business — its logoff is already on the wire, or the system
  times it out.

  Nothing retries, counts, limits or keeps a list. How many connections to run, how frugally, and
  what to do when a release did not land are the caller's, and were never knowable from inside a
  single connection.

  The session a release belongs to is now its `SAP_SESSIONID`, not the cookie header it is sent
  with. The header also carries `sap-XSRF_*`, which rotates within one and the same session, so
  comparing headers made a session stop recognising itself after a token refresh.

- **A logoff that cannot even be assembled no longer escapes the teardown.** Building it can throw
  on its own — a certificate connection whose material is not loaded throws while building the
  agent — and `disconnect()` is documented never to throw and is called from a `finally`, where a
  throw replaces the error that sent the caller there.

### Documentation

- **The cookies are the session, and a logoff ends it for everyone holding them.** A second
  connection given the same cookie jar works in the same ABAP session and can use the locks taken
  in it; `disconnect()` closes that session for all of them, and no connection can see the copies.
  Written down in `STATEFUL_SESSION_GUIDE.md` and on `disconnect()` itself.

### Changed — BREAKING

- **`connect()` fails when the server opened no session**, instead of warning and handing back a
  connection whose first lock would be dead on arrival. Locks are held by the ABAP session, so a
  connection without one can read but can hold nothing; the failure used to surface a request
  later, as `400 Session not found` with the object half-edited.

  Verified rather than inferred: a connection that received no `SAP_SESSIONID` was held open
  against an on-prem system and the session list showed **nothing** for it, while one that
  received the cookie appeared there. No cookie, no session.

  Reported, not decided on. The message says what the server did, what still works, what does
  not, the usual cause — sessions are limited per user and shared with every other tool logged on
  as them — and that nothing is retried here, because whether to wait, retry, or release sessions
  the user still holds depends on what only the caller knows.

  Every transport, not only basic: splitting by authentication type would encode a guess about
  cloud ABAP, whose ADT endpoint would not answer the bearer obtainable here. If a cloud system
  turns out to hold sessions without issuing this cookie, this is the rule to revisit.

### Documentation

- **`STATEFUL_SESSION_GUIDE.md` gains "A Lock Lives In The Session".** That a lock dies with the
  session that took it; that the timeout is an idle one, spent by silence rather than by elapsed
  time — one small request a minute kept a session alive for 45 minutes past a 30-minute window,
  identity unchanged; and that any request in the session resets it, which is why this package
  holds no keepalive timer. Holding a session alive holds a scarce shared slot, and that is the
  caller's decision to make.

## [4.0.0] - 2026-08-16

A JWT connection stops answering with an error of its own making. See
[docs/MIGRATION-4.0.md](docs/MIGRATION-4.0.md).

### Breaking

- **A 403 no longer triggers a token refresh.** It means the server authenticated the caller and
  refused the action anyway, so a new token is the same caller and cannot change the answer.
- **`Error('JWT token has expired. Please re-authenticate.')` is gone.** Both a 401 and a 403 were
  reported with it, and the original `AxiosError` was discarded along with the status and the
  body. The server's error now reaches the caller unchanged. Code matching on that message must
  branch on `error.response.status` instead — which it can now do.

### Fixed

- The substring guard meant to let permission failures past matched three literal strings and SAP
  sends none of them: the type is `ExceptionResourceNoAuthorization`, not `...NoAccess`, and the
  message reads "not authorized", not "No authorization". The list is deleted rather than
  extended — it enumerated prose, so the next unlisted wording would have been the same defect
  ([#30](https://github.com/fr0ster/mcp-abap-connection/issues/30)).
- A 401 that survives a renewal is now logged at ERROR. The previous log fired only when the
  renewal never happened, so the case the deleted message was actually about passed silently.
- `establishSession` no longer refreshes or recurses into itself. `fetchCsrfToken` owns recovery
  during establishment; a second refresh at the outer level asked the same refresher the same
  question, and the recursion was unbounded whenever the refresher kept resolving.
- `JwtAbapConnection.fetchCsrfToken` declared three parameters where the base declares four and
  called `super` with three, silently dropping the `generation` that fences response effects.
  TypeScript accepts that — fewer parameters are assignable to more. Latent rather than live:
  both call sites that pass one are gated on basic auth.

### Changed

- **One credential renewal per caller-visible operation, session included.** Concurrent requests
  meeting the same expired token now share a single token fetch *and* a single session
  re-establishment. Previously each ran its own teardown and recovery — and since `recover` and
  `cleanup` never join, one request's cleanup could tear down the session another had just
  rebuilt, leaving its retry at a closed door.
- The renewal decision is made against the credential state the operation started with, carried
  in a per-connection `AsyncLocalStorage`. A nested token-only refresh no longer passes for a
  session recovery.
- A retry is abandoned with `ADT_NOT_CONNECTED` if the connection was torn down between the last
  lifecycle check and the retry itself.
- `establishSession` takes its CSRF retry defaults from `CSRF_CONFIG` at all four authentication
  types instead of repeating `3, 1000` in each.

### Documentation

- New [MIGRATION-4.0.md](docs/MIGRATION-4.0.md), linked from the README and the docs index, which
  now has an *Upgrading* section — the 2.0 migration guide was in the tree but linked from
  nowhere but a directory listing.
- `USAGE.md` gains the classification table; `STATEFUL_SESSION_GUIDE.md` notes that a 401-driven
  refresh replaces the SAP session and surfaces as `ADT_SESSION_REPLACED` inside a lock window,
  while a 403 tears down nothing; the README and both examples no longer promise a refresh on
  403.

### Known

- Whether some BTP setup answers an *invalid* token with 403 rather than 401 is unobserved and
  tracked in [#32](https://github.com/fr0ster/mcp-abap-connection/issues/32). Preserving the
  original error is what makes the assumption safe to be wrong about.

## [3.0.0] - 2026-08-03

Undoes two mistakes from 2.0.0, four days old. Everything else that release
carried — mandatory `connect()`, replaced-session detection, session verdicts
surviving the retry layers, the Kerberos diagnosis — is unchanged.

### Changed — BREAKING
- **`disconnect()` returns `Promise<void>` and waits for nothing.** It used to
  drain in-flight requests before clearing anything, and that drain had an
  unbounded tail: a request whose caller chose no timeout — a legitimate choice
  for a long poll — could hold a teardown open forever. Because lifecycle
  transitions are serialized, every later `connect()` queued behind it. We
  published a `disconnect()` that resolves; that path could not.

  Deciding when to disconnect is the caller's, and so is preparing for it.
  Requests in flight now run to completion untouched — nothing is aborted — and
  the session state is cleared at once. Requires `@mcp-abap-adt/interfaces`
  **^12.0.0**.
- **A replaced session is always fatal.** It used to be tolerated when no lock
  window was open. Windows are gone (below), and this layer does not know that a
  lock exists, what object it covers or what would release it — so the rule is
  written from what it can know: the ABAP session we were speaking to is not the
  one we are speaking to now, and anything held against the old one is dead.
  Being wrong in this direction costs a reconnect; being wrong the other way
  costs a lock nobody can find.

### Removed — BREAKING
- **`beginWindow()` / `endWindow()`**, and the window accounting in
  `SessionLifecycle`. They were added in 2.0.0 and never worked: `beginWindow()`
  put a label in a map and touched no timeout. The protection they were assumed
  to provide — a span where a short per-request timeout must not abort a
  request — is `beginCriticalSection()` / `endCriticalSection()`, which has done
  it since 1.9.0, is reference-counted, and is **unchanged by this release**. Two
  mechanisms for one idea, and the one promoted into the public API was the
  no-op. Nothing called it: zero callers across every repository that depends on
  this package.

### Added
- **Session-generation fencing.** Removing the wait means a request can settle
  after a later `connect()` established a new session, and the response path
  mutates shared state — cookies, the identity policy, the CSRF cache. A stale
  response would write over the new session and could be read as a replacement,
  tearing down a session that is perfectly healthy. Every lease now carries the
  generation it was admitted under, and a response whose generation is not
  current has its effects skipped. It still resolves normally to its own caller:
  fencing suppresses effects, not results.

  Deliberately not the teardown epoch. Only a caller-initiated teardown moves the
  epoch — a recovery must not cancel itself — so after a session loss and a
  successful recovery, requests from the dead session carry the same epoch as the
  new one and pass straight through a fence built on it.

  The fence sits at the **top of the error path**, before anything reads or
  writes shared state — not merely before the response headers are applied.
  Everything below it acts on the connection rather than on the request: a late
  400 "session not found" would tear down the healthy session established since,
  and a late 401/403 would clear the live session's state, fetch a fresh CSRF
  token and **retry** — replaying a mutation from a dead session inside the live
  one. A stale request now gets its error back and nothing else happens.

### Fixed
- **Our own re-establishment no longer reads as someone else's replacement.**
  With a replacement now always fatal, a deliberate re-authentication would have
  torn the connection down: `invalidateSession()` dropped the cookies but kept
  the tracked identity, so the next cookie looked foreign. Both it and the
  establishment path now forget the identity first. The distinction that matters
  is not "was a lock held" but "did we cause this".

## [2.0.0] - 2026-07-29

The connection owns its session now, and says so. Before this release a stateful
ADT session could be replaced underneath a caller holding a lock — silently,
under an unchanged `sap-adt-connection-id`, with no way for either side to
notice. That is what orphans an edit lock and leaves an object inactive and
locked with nobody able to say whether the connector changed or the session
broke. Migration guide: [`docs/MIGRATION-2.0.md`](docs/MIGRATION-2.0.md).

### Changed — BREAKING
- **`connect()` is mandatory, and it rejects when it fails.** `makeAdtRequest()` now refuses with `ADT_NOT_CONNECTED` unless the connection was explicitly connected, and `connect()` no longer swallows a failed establishment: it used to log a warning, resolve anyway and defer establishment to the first request, which was coherent only while that lazy path existed. Removing it means a swallowed failure would leave a connection reporting success while holding nothing. A caller that never checked `connect()` now fails at startup rather than at the first request — the better failure, but a new one.
- **Consumers must call `connect()` before the first request.** Requests are also refused after `disconnect()` and after `reset()`, until the next `connect()`. An in-flight request is not cut off: a teardown drains before it clears anything.

### Added
- **`disconnect(): Promise<ITeardownReport>`.** Resolves rather than throws, and reports what the teardown could not finish: `abandonedWindows` names the lock windows still open when the bounded wait gave up, `releasePending` says a transport release is still outstanding. A caller learns which locks it must clean up by hand instead of discovering them on the next developer's screen.
- **`isConnected()` and `getSessionIdentity()`.** The session is observable now: whether a caller may work, and which ABAP session it would work over. The identity is derived from the `SAP_SESSIONID*` cookies and deliberately excludes `sap-XSRF_*`, which rotates on a token refresh *within* one session — folding it in would report an ordinary refresh as a new session.
- **`beginWindow(label)` / `endWindow(token)`.** Marks a span that must not lose its session, such as the interval between LOCK and UNLOCK. A teardown requested during an open window waits for it, bounded by an absolute ceiling measured from the request; on expiry the window is reported as abandoned rather than silently dropped.
- **The session lifecycle is on the shared contract, as capability atoms.** `AbstractAbapConnection` now declares `implements ISessionLifecycleAware, ILockWindowAware` from `@mcp-abap-adt/interfaces` 11.5.0, and `ITeardownReport`, `WindowToken`, `ADT_SESSION_ERROR` and `AdtSessionErrorCode` come from there. **Import them from `@mcp-abap-adt/interfaces`, not from this package** — it deliberately does not re-export them, because a contract type with two names is a contract type that can drift.

  Atoms rather than five more methods on `IAbapConnection`: that interface is the minimum every transport can honour, and `RfcAbapConnection` owns no HTTP session and can open no lock window. Requiring these of every connection would force a transport with no session to implement a lie. Narrow to the atom you need — `IAbapConnection & ILockWindowAware` — and the compiler rejects an RFC connection at the call site instead of failing at runtime.

### Fixed
- **A replaced session is now detected and raised instead of absorbed.** Responses are observed through one path that updates the cookies *and* applies the identity policy together; ten call sites used to update the cookies alone, which mutated the fingerprint and made a replacement indistinguishable from the session it replaced. A lost session raises `ADT_SESSION_REPLACED` and tears down, rather than letting the next request run against a session the caller never opened.
- **Session verdicts survive the retry layers.** Three nested catches — the CSRF retry, the 401-on-GET path and the endpoint fallback — used to swallow a session verdict and retry into a *new* session, where the replacement read as `unchanged` and the loss was gone for good.
- **A failed establishment leaves nothing behind.** A rejecting response could still carry a `Set-Cookie`, and every auth subclass treats a cookie as proof that auth is settled, so the *next* `connect()` went out with no credentials at all and failed for an unrelated reason. Transport state and the session identity are both dropped when `establishSession()` throws; `getSessionIdentity()` no longer names a session that was never established.
- **Kerberos: the first challenge is diagnosed, not the fourth.** The connect-time CSRF fetch inherited a 3-retry default while a GSS token is one-shot, so the diagnosis was drawn from a replayed — or credential-less — request. Multi-leg SPNEGO (RFC 4559) is still unsupported, but a landscape that needs it now fails at `connect()` saying so, instead of being misreported as rejected credentials.
- **The CSRF token fetch stays inside the ADT conversation** (also released in 1.10.1).
- **The test suite is green on a clean install.** `rfc-params.test.ts` called `jest.mock()` on `@mcp-abap-adt/sap-rfc-lite`, an **optional** dependency with a native build against the SAP NW RFC SDK. On any machine without that SDK npm skips it silently and `jest.mock()` cannot resolve it, so the suite failed — for everyone but whoever had a `node_modules` left over from an install that succeeded. Mocked `{ virtual: true }` now: the test replaces the module entirely and never wanted the real one.

### Security
- Production audit is clean. `brace-expansion` remains reachable only through `jest` and is pinned by an override; it never ships.

### Dependencies
- `@mcp-abap-adt/interfaces` 7.2.0 → **11.5.0**, now a real requirement rather than a version bump: this release imports the connection capability atoms from it. Crossing 8–11 was a no-op — those breaking changes are all in ADT object capability types, which the connector never imports — and it also closes the drift against `adt-clients` and `auth-providers`, both already on 11.x.

## [1.10.2] - 2026-07-27

### Added
- **`SessionLifecycle` — the session-lifecycle core, internal for now.** Owns what the connection cannot express today: session state and identity, a serializing tail for lifecycle transitions, admission accounting with a teardown epoch, lock windows counted per occurrence, and a drain bounded by an absolute ceiling. It knows nothing of SAP, HTTP, RFC or cookies — identities are opaque `name → value` maps, windows are opaque labels — which is why its 29 tests need no server. **Not exported from the package index and not yet used by any connection**, so this release changes no behaviour and no public API; it lands the piece that the rest of the session work (fr0ster/mcp-abap-connection#15) will be composed from. Design: `docs/superpowers/specs/2026-07-27-session-lifecycle-design.md` in `@mcp-abap-adt/adt-clients`.

## [1.10.1] - 2026-07-27

### Fixed
- **CSRF token fetch now stays inside the ADT conversation.** `makeAdtRequest` sends `sap-adt-connection-id` on every request, for all session types, but the token fetch assembled its own headers (auth + `x-csrf-token: fetch` + `Accept` + `Cookie`) and omitted it. A fetch triggered while a lock was held therefore reached the server as a caller that merely presented the same cookies, with no way for either side to relate it to the conversation that opened the session. The fetch now carries the connection id like every other request.

## [1.10.0] - 2026-07-16

### Added
- **Uninterruptible critical sections for lock → modify → unlock chains.** A short per-request timeout was aborting requests mid-flight during a stateful lock → PUT/activate → unlock chain; aborting the socket drops the stateful ADT session and orphans the lock handle, leaving the object **locked and inactive**. New connection methods `beginCriticalSection()` / `endCriticalSection()` (reference-counted) plus `isInCriticalSection()`: while in a critical section, `makeAdtRequest` raises the effective timeout to a large ceiling (`getCriticalSectionTimeout()`, env `SAP_TIMEOUT_CRITICAL`, default `600000` ms) instead of the short per-request timeout, so slow PUT/activate/unlock requests run to completion rather than being interrupted. Consumers wrap a mutating operation with `beginCriticalSection()` before locking and `endCriticalSection()` in a `finally` after unlocking. Additive and backward-compatible (no behavior change outside a critical section).

## [1.9.1] - 2026-05-24

### Added
- **NTLM hard-reject for Kerberos auth.** When `KerberosAbapConnection` receives a 401/403 whose `WWW-Authenticate` header indicates NTLM (direct `NTLM` scheme, or an NTLM token tunneled via `Negotiate` — base64 prefix `TlRMTVNTUAA` = `NTLMSSP\0`), it now throws a clear error instead of swallowing it. Prevents a silent downgrade to weaker NTLM; only Kerberos/SPNEGO is accepted. New `isNtlmChallenge()` helper (`src/auth/ntlm.ts`).

## [1.9.0] - 2026-05-24

### Added

- **Certificate (mTLS) authentication** — `CertificateAbapConnection` injects client-cert material into the axios `https.Agent` via a new protected `getHttpsAgentOptions()` hook on `AbstractAbapConnection`. Material loaded from PEM (`certPath`+`certKeyPath`) or PFX (`certPfxPath`+`certPassphrase`) by the injectable `FileCertificateMaterialLoader` (`ICertificateMaterialLoader`).
- **Kerberos / SPNEGO authentication** — `KerberosAbapConnection` generates a single-leg Negotiate token locally via `generateSpnegoToken()` (lazy wrapper over the optional `kerberos` native package, declared in `optionalDependencies`), sends `Authorization: Negotiate <token>` on the first request, then reuses the SAP session cookie.
- `createAbapConnection()` routes `authType: 'certificate'` and `'kerberos'`; both reject `connectionType: 'rfc'`. New optional `certLoader` factory option.
- `sapConfigSignature()` includes cert paths / SPN (secrets never embedded — passphrase recorded as `'set'`/null only).

### Notes

- Certificate and Kerberos are connection-layer auth types (on-prem HTTP); they bypass the auth-broker and auth-providers. Requires `@mcp-abap-adt/interfaces@^7.2.0`.
- Both connections require `connect()` before the first request; calling a request first fails loudly (cert: throws on missing material; kerberos: throws on missing token).

## [1.7.0] - 2026-04-14

### Changed

- Update `@mcp-abap-adt/interfaces` to `^7.0.0` (adds `ServiceBindingVariant` type and `connect()` method in `IAbapConnection`)

## 1.5.3 - 2026-03-12

### Added
- **RFC stateful session support**: `setSessionType('stateful')` now injects `x-sap-adt-sessiontype: stateful` header and captures `set-cookie` from LOCK responses for cookie replay in subsequent requests (PUT, UNLOCK). This enables lock/update/unlock workflows for package objects over RFC, which require HTTP session ownership validation. `setSessionType('stateless')` clears the captured cookie.

## 1.5.2 - 2026-03-12

### Added
- **RFC debug logging**: `RfcAbapConnection` now logs full request headers, request body, response headers, and response body at `debug` level. Enable with `DEBUG_CONNECTORS=true` and `AUTH_LOG_LEVEL=debug`.

## [1.5.1] - 2026-03-09

### Fixed
- **RFC query params encoding**: `RfcAbapConnection.makeAdtRequest` now encodes `params` into the URI query string. Previously `params` were silently ignored, causing failures for package validation, transport checks, and any ADT operation using query parameters over RFC connections.

## [1.4.2] - 2026-03-06

### Added
- `reset()` method on `RfcAbapConnection` — delegates to `close()` for interface compatibility with HTTP connections.

## [1.4.1] - 2026-03-06

### Fixed
- Fix RFC STATUS_LINE parsing: use correct field names `STATUS_CODE`/`REASON_PHRASE` (not `CODE`/`REASON`). STATUS_CODE is returned as string — now parsed with `parseInt`.
- Remove `sap-client` URI parameter from RFC requests — the RFC session is already logged into the correct client via connection parameters. Adding `sap-client` caused "object not found" on some systems.
- Add fallback exception XML detection: when STATUS_LINE is empty (legacy systems), parse `<exc:exception>` body to derive HTTP status codes (404, 403, 409, 423, etc.).

## [1.4.0] - 2026-03-06

### Added
- `RfcAbapConnection` — RFC-based connection for legacy SAP systems (BASIS < 7.50) that don't support stateful HTTP sessions. Uses standard `SADT_REST_RFC_ENDPOINT` FM (the same FM that Eclipse ADT uses via JCo) to tunnel ADT REST requests over RFC. Solves HTTP 423 "invalid lock handle" on older systems.
- `authType: 'rfc'` support in `createAbapConnection()` factory.
- RFC connection parameters (ashost, sysnr) are derived from the existing `config.url` field — no config changes needed.

### Changed
- Updated dependency `@mcp-abap-adt/interfaces` to `^2.7.0` (adds `'rfc'` to `SapAuthType` union).

### Notes
- `node-rfc` is **not** a declared dependency. Users who need RFC connections must install it manually (`npm install node-rfc`) along with SAP NW RFC SDK.
- RFC connections are inherently stateful — `setSessionType()` is a no-op.

## [1.1.0] - 2026-02-13

### Added
- Added generic `GenericWebSocketTransport` implementation with injected WS factory and message envelope handling.
- Re-exported WebSocket transport interfaces from `@mcp-abap-adt/interfaces` and transport class from package root.

### Changed
- Updated dependency `@mcp-abap-adt/interfaces` to `^2.4.0`.

## [1.0.1] - 2026-02-10

### Changed
- Dependency updates: `axios`, `commander`, `@biomejs/biome`, `@types/node`.

## [1.0.0] - 2026-02-10

### Added
- `SamlAbapConnection` for cookie-based SAML sessions and `createAbapConnection` support for `authType: 'saml'`.
- SAML session cookie support in `SapConfig` and `sapConfigSignature()`.
- Unit tests for SAML connection, connection factory routing, and config signature.

### Changed
- **Conditional Logging Support**: Connection package now fully supports conditional logging via `undefined` logger
  - When `undefined` is passed as logger parameter, connection operates silently (no logging output)
  - This enables test environments to control logging verbosity via environment variables
  - Tests can now pass `undefined` logger when `DEBUG_CONNECTION`, `DEBUG_CONN`, or `DEBUG_CONNECTORS` are not set
  - Connection uses optional chaining (`logger?.info()`, `logger?.debug()`, etc.) for all logging calls
  - No breaking changes - existing code with logger continues to work as before

## [0.2.8] - 2025-12-24

### Changed
- **Dependencies**: Updated `@mcp-abap-adt/interfaces` from `^0.2.5` to `^0.2.13`

## [0.2.7] - 2025-12-23
### Fixed
- Fixed LICENSE file - corrected copyright attribution (removed incorrect fork author)

## [0.2.6] - 2025-12-22

### Changed
- **Biome Migration**: Migrated from ESLint/Prettier to Biome for linting and formatting
  - Added `@biomejs/biome` as dev dependency
  - Added `lint`, `lint:check`, and `format` scripts to package.json
  - Integrated Biome check into build process (`npx biome check src --diagnostic-level=error`)
  - Updated Node.js imports to use `node:` protocol (`crypto`, `https`)
- **Type Safety**: Improved type safety by replacing `any` with `unknown`
  - `AbstractAbapConnection.ts`: `updateCookiesFromResponse` method parameter changed from `Record<string, any>` to `Record<string, unknown>`
  - `tokenRefresh.ts`: `error` parameter in catch block changed from `any` to `unknown` with added type guards

### Fixed
- Fixed computed property access by using literal keys where possible (`Authorization`, `Accept`, `Cookie` headers)
- Fixed non-null assertions by adding proper null checks (`JwtAbapConnection.ts`)
- Fixed optional chaining usage in `tokenRefresh.ts`
- Removed unused imports (`AbapConnection.ts`)
- Improved error handling with proper type guards for `unknown` error types

## [0.2.5] - 2025-12-21

### Added
- **connectionFactory tokenRefresher**: `createAbapConnection()` now accepts optional 4th parameter `tokenRefresher`
  - Passes through to `JwtAbapConnection` for automatic token refresh DI
  - Enables external token management via `AuthBroker.createTokenRefresher()`

## [0.2.4] - 2025-12-21

### Added
- **ITokenRefresher Support**: `JwtAbapConnection` now supports automatic token refresh via dependency injection
  - New optional `tokenRefresher` parameter in constructor
  - If provided, 401/403 errors trigger automatic token refresh and request retry
  - If not provided, legacy behavior (throw error on expired token)
  - Works with `AuthBroker.createTokenRefresher(destination)` from `@mcp-abap-adt/auth-broker`

### Changed
- **Dependencies**: Updated `@mcp-abap-adt/interfaces` to `^0.2.5`
  - New `ITokenRefresher` interface for token management DI
  - Simplified `IAbapConnection` interface

### Usage Example
```typescript
import { JwtAbapConnection } from '@mcp-abap-adt/connection';
import { AuthBroker } from '@mcp-abap-adt/auth-broker';

// Create token refresher from broker
const tokenRefresher = broker.createTokenRefresher('TRIAL');

// Inject into connection - 401/403 handled automatically
const connection = new JwtAbapConnection(config, logger, sessionId, tokenRefresher);
```

## [0.2.3] - 2025-12-19

### Fixed
- **Network Error Detection**: Add proper detection and handling of network-level errors in `AbstractAbapConnection.makeAdtRequest()`
  - Detect network errors: `ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`, `ECONNRESET`, `ENETUNREACH`, `EHOSTUNREACH`
  - Skip retry logic for network errors (CSRF token retry, 401 cookie retry)
  - Throw network errors immediately with clear error message
  - Prevents confusing error messages when VPN is down or server is unreachable
  - Network errors now clearly indicate infrastructure issues vs application errors

### Changed
- **Error Handling**: Improved error handling logic to distinguish between network errors and HTTP errors
  - Network errors (connection issues) are now handled separately from HTTP errors (401, 403, 404)
  - No retry attempts for network errors (retries cannot fix infrastructure issues)
  - Better error logging with network error context

### Documentation
- Added "Network Error Detection" section to `docs/USAGE.md` with examples and best practices
- Documented all detected network error codes and their meanings
- Added error handling examples showing how to handle network vs HTTP errors

## [0.2.2] - 2025-12-13

### Fixed
- Add missing `ILogger` import from `@mcp-abap-adt/interfaces` to restore TypeScript build

## [0.2.1] - 2025-12-13

### Changed
- Dependency bump: `@mcp-abap-adt/interfaces` → `^0.1.16` to align with latest interfaces release
- Repository metadata: point package links to `fr0ster/mcp-abap-connection` (correct repo)

## [0.2.0] - 2025-12-08

### Breaking Changes

- **Token Refresh Removed**: Token refresh functionality has been completely removed from this package
  - `refreshToken()` method removed from `JwtAbapConnection`
  - `canRefreshToken()` method removed from `JwtAbapConnection`
  - All automatic token refresh logic removed from connection classes
  - Token refresh is now handled exclusively by `@mcp-abap-adt/auth-broker` package
  - This is a breaking change - code that relied on connection-level token refresh will need to use auth-broker instead

- **Logger is Optional**: Logger parameter is now optional in all connection constructors
  - `BaseAbapConnection`, `JwtAbapConnection`, and `createAbapConnection()` now accept `logger?: ILogger | null`
  - All logger calls use optional chaining (`logger?.info()`, `logger?.debug()`, etc.)
  - If no logger is provided, no logging output is produced (no-op behavior)
  - This allows using connections without requiring a logger instance

- **Session Storage Removed**: Session storage functionality has been completely removed from this package
  - `sessionStorage` parameter removed from all connection constructors (`BaseAbapConnection`, `JwtAbapConnection`, `createAbapConnection()`)
  - All session storage methods removed: `setSessionStorage()`, `getSessionStorage()`, `loadSessionState()`, `saveSessionState()`, `clearSessionState()`, `getSessionState()`, `setSessionState()`
  - `FileSessionStorage` utility class removed
  - Session state persistence is now handled exclusively by `@mcp-abap-adt/auth-broker` package
  - Connection package now handles only HTTP communication and session headers (cookies, CSRF tokens) without persistence
  - This is a breaking change - code that relied on connection-level session storage will need to use auth-broker instead

### Changed

- **Connection Package Scope**: Package now focuses solely on HTTP connection management
  - Removed all token refresh logic from `JwtAbapConnection`
  - Removed all token refresh logic from `connect()`, `makeAdtRequest()`, and `fetchCsrfToken()` methods
  - Removed all session storage and state persistence logic
  - Connection package now handles only HTTP communication and session headers (cookies, CSRF tokens)
  - Token lifecycle management and session state persistence are delegated to auth-broker package

### Removed

- **Token Refresh Methods**: 
  - `refreshToken()` method removed from `JwtAbapConnection`
  - `canRefreshToken()` method removed from `JwtAbapConnection`
  - `tokenRefreshInProgress` private field removed
  - Import of `refreshJwtToken` utility removed

- **Token Refresh Tests**:
  - `auto-refresh.test.ts` removed
  - Replaced with simplified `jwt-connection.test.ts` that tests only configuration validation

- **Session Storage Components**:
  - `FileSessionStorage` utility class removed
  - `ISessionStorage` and `SessionState` type exports removed
  - All session storage related imports and exports removed

### Migration Guide

If you were using token refresh functionality:

**Before (0.1.x)**:
```typescript
const connection = new JwtAbapConnection(config, logger);
if (connection.canRefreshToken()) {
  await connection.refreshToken();
}
```

**After (0.2.0)**:
```typescript
// Token refresh is now handled by auth-broker
// Connection package only handles HTTP communication
const connection = new JwtAbapConnection(config, logger);
// No refreshToken() or canRefreshToken() methods available
```

**Logger Usage**:
```typescript
// Logger is now optional
const connection = new JwtAbapConnection(config); // No logger - no logging output
const connection = new JwtAbapConnection(config, logger); // With logger - logging enabled
const connection = new JwtAbapConnection(config, null); // Explicitly no logger
```

If you were using session storage functionality:

**Before (0.1.x)**:
```typescript
import { FileSessionStorage } from '@mcp-abap-adt/connection';

const sessionStorage = new FileSessionStorage();
const connection = new JwtAbapConnection(config, logger, sessionStorage);
await connection.saveSessionState();
const state = await connection.getSessionState();
```

**After (0.2.0)**:
```typescript
// Session storage is now handled by auth-broker
// Connection package only handles HTTP communication
const connection = new JwtAbapConnection(config, logger);
// No sessionStorage parameter, no saveSessionState() or getSessionState() methods
```

## [0.1.15] - 2025-12-05

### Changed
- **Logger Interface Migration**: Migrated from specialized logger methods to standard `ILogger` interface
  - Replaced `logger.csrfToken()` calls with standard `debug()` and `error()` methods
  - Replaced `logger.tlsConfig()` calls with standard `debug()` method
  - Now uses only `ILogger` interface from `@mcp-abap-adt/interfaces` without dependency on concrete logger implementation
  - Follows Dependency Inversion Principle - depends on interface, not implementation

### Added
- **npm Configuration**: Added `.npmrc` file with `prefer-online=true` to ensure packages are installed from npmjs.com registry instead of local file system dependencies

## [0.1.14] - 2025-12-04

### Added
- **Interfaces Package Integration**: Migrated to use `@mcp-abap-adt/interfaces` package for all interface definitions
  - All interfaces now imported from shared package
  - Backward compatibility maintained with type aliases
  - Dependency on `@mcp-abap-adt/interfaces@^0.1.0` added

### Changed
- **Interface Renaming**: Interfaces renamed to follow `I` prefix convention:
  - `SapConfig` → `ISapConfig` (type alias for backward compatibility)
  - `AbapConnection` → `IAbapConnection` (type alias for backward compatibility)
  - `AbapRequestOptions` → `IAbapRequestOptions` (type alias for backward compatibility)
  - `SessionState` → `ISessionState` (type alias for backward compatibility)
  - `TokenRefreshResult` → `ITokenRefreshResult` (type alias for backward compatibility)
  - `TimeoutConfig` → `ITimeoutConfig` (type alias for backward compatibility)
  - Old names still work via type aliases for backward compatibility

### Documentation
- **Responsibilities and Design Principles**: Added comprehensive documentation section explaining package responsibilities and design principles

## [0.1.13] - 2025-12-01

### Added
- **CSRF Configuration Export**: Exported `CSRF_CONFIG` and `CSRF_ERROR_MESSAGES` constants for consistent CSRF token handling across different connection implementations
  - `CSRF_CONFIG`: Centralized constants for CSRF token fetching (retry count, delay, endpoint, headers)
  - `CSRF_ERROR_MESSAGES`: Standardized error messages for CSRF token operations
  - Enables other projects (e.g., Cloud SDK-based connections) to use the same CSRF configuration
  - Rationale in commit `ba12a42`; the standalone proposal document it linked is no longer in the tree

### Changed
- **CSRF Token Endpoint**: Updated CSRF token fetching to use `/sap/bc/adt/core/discovery` endpoint instead of `/sap/bc/adt/discovery`
  - Lighter response payload
  - Available on all SAP systems (on-premise and cloud)
  - Standard ADT discovery endpoint

## [0.1.12] - 2025-11-28

### Changed
- **BREAKING**: Removed all file reading functionality from connection package:
  - Connection package no longer reads `.env` files or any configuration files
  - Connection package no longer depends on `dotenv` or file system operations for configuration
  - Consumers must now pass `SapConfig` directly to connection constructors
  - This change improves separation of concerns: connection layer is now purely about connection logic, not configuration management

### Removed
- `loadEnvFile(envPath?: string): boolean` - Function that loaded `.env` files
- `loadConfigFromEnvFile(envPath?: string): SapConfig` - Convenience function that combined file loading and config reading
- `getConfigFromEnv(): SapConfig` - Function that read configuration from `process.env`
- All file system dependencies (`fs`, `path`) from `sapConfig.ts`
- All `dotenv` usage and dependencies from the package

### Fixed
- Resolved `stdio` mode output corruption issues by removing `dotenv` dependency
- Connection package is now cleaner and more focused on connection logic only
- Configuration management is now the responsibility of consumers (e.g., `mcp-abap-adt`)

### Migration Guide
If you were using `getConfigFromEnv()` or `loadConfigFromEnvFile()`:
1. Read environment variables in your application code (using `dotenv` or manual parsing)
2. Create `SapConfig` object from environment variables
3. Pass `SapConfig` directly to `createAbapConnection()` or connection constructors

Example:
```typescript
// Before (0.1.11 and earlier):
import { loadConfigFromEnvFile, createAbapConnection } from '@mcp-abap-adt/connection';
const config = loadConfigFromEnvFile();
const connection = createAbapConnection(config, logger);

// After (0.1.12+):
import { SapConfig, createAbapConnection } from '@mcp-abap-adt/connection';
// Load .env file in your application (using dotenv or manual parsing)
const config: SapConfig = {
  url: process.env.SAP_URL!,
  authType: 'jwt',
  jwtToken: process.env.SAP_JWT_TOKEN!,
  // ... other config
};
const connection = createAbapConnection(config, logger);
```

## [0.1.11] - 2025-11-25

### Changed
- Updated documentation:
  - `docs/JWT_AUTH_TOOLS.md`: Added examples showing token expiry information in generated `.env` files, explained automatic expiry detection feature
  - `docs/INSTALLATION.md`: Updated JWT authentication section with token expiry examples, added manual setup option, updated version to 0.1.10
  - Documentation now reflects the new token expiry feature introduced in 0.1.10 and provides clear guidance for users

## [0.1.10] - 2025-11-25

### Added
- Token expiry information in `.env` file generated by `sap-abap-auth` CLI:
  - Automatic JWT token expiry date extraction and display
  - Automatic refresh token expiry date extraction and display
  - Human-readable expiry dates in UTC timezone
  - ISO 8601 formatted expiry timestamps
  - Comments added at the beginning of `.env` file for easy reference
- `getTokenExpiry()` utility function in `sap-abap-auth.js`:
  - Decodes JWT tokens to extract expiration information
  - Handles base64url encoding/decoding
  - Returns structured expiry information (timestamp, date, readable format)
  - Gracefully handles invalid or non-standard JWT tokens

### Changed
- Enhanced `updateEnvFile()` function in `sap-abap-auth.js`:
  - Now includes token expiry comments at the beginning of `.env` files
  - Provides clear visibility into when tokens will expire
  - Helps users proactively refresh tokens before expiration

## [0.1.9] - 2025-11-23

### Changed
- Updated documentation in README.md:
  - Added information about new API methods (`getSessionId()`, `setSessionType()`)
  - Enhanced `AbapConnection` interface documentation
  - Added Changelog section with link to CHANGELOG.md
  - Fixed documentation links to use `docs/` directory
  - Specified current version (0.1.8) with key features
- Updated CHANGELOG.md:
  - Added detailed descriptions for all versions (0.1.1-0.1.8)
  - Fixed version ordering (newest to oldest)
  - Added proper version links for all releases
  - Documented all features, changes, and fixes for each version

### Added
- Comprehensive version history documentation
- Version comparison links in CHANGELOG

## [0.1.8] - 2025-11-22

### Changed
- Refactored base URL handling in `AbstractAbapConnection`:
  - Removed deprecated `setBaseUrl()` and `getBaseUrl()` methods
  - Base URL now managed internally via constructor
  - Improved URL construction consistency
- Enhanced session management:
  - Added `getSessionId()` method to retrieve current session ID
  - Added `setSessionType()` method to switch between stateful/stateless modes
  - Session ID now auto-generated if not provided
  - Improved session state management in `AbstractAbapConnection`

### Added
- cSpell configuration for custom words in settings.json
- Automatic session ID generation when not explicitly provided
- GitHub Actions workflow for automated release process
- Environment file loading and configuration utilities
- `getSessionId()` and `setSessionType()` public methods for better session control

### Removed
- Deprecated `setBaseUrl()` and `getBaseUrl()` methods from `AbstractAbapConnection`
  - Use constructor parameter instead for setting base URL

### Fixed
- Session ID generation now more robust
- Base URL handling more consistent across connection types

## [0.1.7] - 2025-11-22

### Changed
- Refactored base URL handling in `AbstractAbapConnection`:
  - Base URL construction now centralized and consistent
  - Improved URL parsing and validation
  - Removed deprecated URL handling methods

### Removed
- Deprecated methods for base URL manipulation
  - Use constructor-based URL configuration instead

## [0.1.6] - 2025-11-22

### Added
- `getSessionId()` method to retrieve current session ID
- `setSessionType()` method to programmatically switch between stateful/stateless modes
- Better session management API for external control

### Changed
- Enhanced session management with more granular control
- Session type can now be changed after connection creation

## [0.1.5] - 2025-11-22

### Changed
- Refactored session ID generation and state management in `AbstractAbapConnection`
- Improved session state persistence logic
- Better handling of session lifecycle

### Fixed
- Session state management edge cases
- Session ID consistency across connection lifecycle

## [0.1.4] - 2025-11-21

### Added
- Automatic session ID generation when not explicitly provided
- Session ID now auto-generated using UUID if not specified
- Improved session management for stateful connections

### Changed
- Session creation logic simplified - no manual ID required
- Default session behavior more intuitive

## [0.1.3] - 2025-11-20

### Added
- GitHub Actions workflow for automated release process
- Automated npm publishing on version tags
- CI/CD pipeline for package releases

### Changed
- Release process now automated via GitHub Actions
- Version tagging triggers automatic npm publish

## [0.1.2] - 2025-11-20

### Changed
- Updated dependencies to latest versions
- Enhanced TypeScript configuration for better type safety
- Improved build output structure

### Added
- Better TypeScript compiler options
- Stricter type checking enabled

## 0.1.0 - 2024-11-14

### Changed
- **BREAKING**: Architecture refactoring for proper separation of concerns:
  - `connect()` method changed from concrete to **abstract** in `AbstractAbapConnection`
  - Each authentication type now implements its own `connect()` logic:
    - `BaseAbapConnection`: Basic auth with CSRF token fetch, logs warnings on errors
    - `JwtAbapConnection`: JWT auth with automatic token refresh on 401/403 errors
  - `fetchCsrfToken()` changed from `private` to `protected` for use by concrete implementations
  - Added protected getters/setters: `getCsrfToken()`, `setCsrfToken()`, `getCookies()`
  - Removed ALL JWT-specific logic from `AbstractAbapConnection`:
    - Removed JWT expiration checks from `connect()`
    - Removed JWT error handling from base class
    - Base class is now completely auth-agnostic
  - `JwtAbapConnection.connect()` now handles:
    - Token expiration detection (401/403 errors)
    - Permission vs auth error distinction (`ExceptionResourceNoAccess` check)
    - Automatic token refresh and retry
  - `JwtAbapConnection.makeAdtRequest()` override handles JWT refresh for regular requests
  - Previous architecture cleanup (from earlier versions):
    - `BaseAbapConnection` (abstract) → `AbstractAbapConnection` 
    - `OnPremAbapConnection` → `BaseAbapConnection`
    - `CloudAbapConnection` → `JwtAbapConnection`

### Added
- Automatic JWT token refresh functionality for cloud connections
  - Auto-refresh on 401/403 errors in both `connect()` and `makeAdtRequest()`
  - Permission error detection: skips refresh for "ExceptionResourceNoAccess", "No authorization", "Missing authorization"
  - `canRefreshToken()` method to check if refresh credentials available
  - `refreshToken()` method to refresh JWT using UAA OAuth2 endpoint
  - Concurrent refresh protection (prevents multiple simultaneous refresh attempts)
- Protected helper methods in `AbstractAbapConnection` for subclass use:
  - `fetchCsrfToken()` - CSRF token fetching with retry logic
  - `getCsrfToken()`, `setCsrfToken()` - CSRF token management
  - `getCookies()` - Cookie access for concrete implementations
- Unit tests for auto-refresh logic (`src/__tests__/auto-refresh.test.ts`)
- Documentation structure:
  - `docs/INSTALLATION.md` - Installation guide
  - `docs/USAGE.md` - Usage examples and API documentation
  - `docs/CUSTOM_SESSION_STORAGE.md` - Custom session storage implementation
- Example files:
  - `examples/basic-connection.js` - Simple connection example
  - `examples/session-persistence.js` - FileSessionStorage usage
  - Updated `examples/README.md` with all examples

### Removed
- JWT-specific logic from `AbstractAbapConnection`:
  - Removed `isJwtExpiredError()` helper method
  - Removed JWT refresh logic from base `connect()` method
  - Removed JWT error messages from abstract class
- `AbstractAbapConnection` from public exports (internal use only)
  - Only `BaseAbapConnection` and `JwtAbapConnection` are exported publicly
- `AUTO_REFRESH_IMPROVEMENTS.md` (temporary document, content moved to CHANGELOG)
- `CONNECTION_LAYER_ROADMAP.md` (roadmap belongs in root project)
- `PUBLICATION_ROADMAP.md` (roadmap belongs in root project)

### Fixed
- JWT token refresh now properly handles connection errors (401/403 during initial connect)
- Permission errors (403 with "ExceptionResourceNoAccess") no longer trigger JWT refresh loops
- Proper separation: base class handles HTTP/session, concrete classes handle auth-specific errors
- Auto-refresh not triggering due to `canRefreshToken()` returning false
  - Root cause: Test configuration not reading UAA credentials from environment
  - Fixed in `packages/adt-clients` by updating `getConfig()` to read UAA variables

## 0.1.0 - 2024-11-14

### Changed
- **BREAKING**: Architecture refactoring for proper separation of concerns:
  - `connect()` method changed from concrete to **abstract** in `AbstractAbapConnection`
  - Each authentication type now implements its own `connect()` logic:
    - `BaseAbapConnection`: Basic auth with CSRF token fetch, logs warnings on errors
    - `JwtAbapConnection`: JWT auth with automatic token refresh on 401/403 errors
  - `fetchCsrfToken()` changed from `private` to `protected` for use by concrete implementations
  - Added protected getters/setters: `getCsrfToken()`, `setCsrfToken()`, `getCookies()`
  - Removed ALL JWT-specific logic from `AbstractAbapConnection`:
    - Removed JWT expiration checks from `connect()`
    - Removed JWT error handling from base class
    - Base class is now completely auth-agnostic
  - `JwtAbapConnection.connect()` now handles:
    - Token expiration detection (401/403 errors)
    - Permission vs auth error distinction (`ExceptionResourceNoAccess` check)
    - Automatic token refresh and retry
  - `JwtAbapConnection.makeAdtRequest()` override handles JWT refresh for regular requests
  - Previous architecture cleanup (from earlier versions):
    - `BaseAbapConnection` (abstract) → `AbstractAbapConnection` 
    - `OnPremAbapConnection` → `BaseAbapConnection`
    - `CloudAbapConnection` → `JwtAbapConnection`

### Added
- Initial release of `@mcp-abap-adt/connection` package
- Support for Basic Auth (on-premise systems)
- Support for JWT/OAuth2 (SAP BTP cloud systems)
- CSRF token management
- Cookie-based session management
- `FileSessionStorage` for session persistence
- `ISessionStorage` interface for custom session storage
- CLI tool (`sap-abap-auth`) for browser-based authentication
- TypeScript type definitions
- Configurable timeouts for different operation types
- Custom logger interface (`ILogger`)
- Connection factory (`createAbapConnection()`)
- `BaseAbapConnection` for basic auth (formerly `OnPremAbapConnection`)
- `JwtAbapConnection` for JWT auth (formerly `CloudAbapConnection`)
- Session state management (`getSessionState()`, `setSessionState()`)
- Automatic JWT token refresh functionality for cloud connections
  - Auto-refresh on 401/403 errors in both `connect()` and `makeAdtRequest()`
  - Permission error detection: skips refresh for "ExceptionResourceNoAccess", "No authorization", "Missing authorization"
  - `canRefreshToken()` method to check if refresh credentials available
  - `refreshToken()` method to refresh JWT using UAA OAuth2 endpoint
  - Concurrent refresh protection (prevents multiple simultaneous refresh attempts)
- Protected helper methods in `AbstractAbapConnection` for subclass use:
  - `fetchCsrfToken()` - CSRF token fetching with retry logic
  - `getCsrfToken()`, `setCsrfToken()` - CSRF token management
  - `getCookies()` - Cookie access for concrete implementations
- Unit tests for auto-refresh logic (`src/__tests__/auto-refresh.test.ts`)
- Documentation structure:
  - `docs/INSTALLATION.md` - Installation guide
  - `docs/USAGE.md` - Usage examples and API documentation
  - `docs/CUSTOM_SESSION_STORAGE.md` - Custom session storage implementation
  - `docs/STATEFUL_SESSION_GUIDE.md` - Session state management guide
- Example files:
  - `examples/basic-connection.js` - Simple connection example
  - `examples/session-persistence.js` - FileSessionStorage usage
  - `examples/README.md` with all examples

### Removed
- JWT-specific logic from `AbstractAbapConnection`:
  - Removed `isJwtExpiredError()` helper method
  - Removed JWT refresh logic from base `connect()` method
  - Removed JWT error messages from abstract class
- `AbstractAbapConnection` from public exports (internal use only)
  - Only `BaseAbapConnection` and `JwtAbapConnection` are exported publicly

### Fixed
- JWT token refresh now properly handles connection errors (401/403 during initial connect)
- Permission errors (403 with "ExceptionResourceNoAccess") no longer trigger JWT refresh loops
- Proper separation: base class handles HTTP/session, concrete classes handle auth-specific errors
[Unreleased]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.3.0...HEAD
[25.3.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.2.3...v25.3.0
[25.2.3]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.2.2...v25.2.3
[25.2.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.2.1...v25.2.2
[25.2.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.2.0...v25.2.1
[25.2.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.1.0...v25.2.0
[25.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.0.1...v25.1.0
[25.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v25.0.0...v25.0.1
[25.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v24.0.0...v25.0.0
[24.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v23.0.0...v24.0.0
[23.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v22.0.1...v23.0.0
[22.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v22.0.0...v22.0.1
[22.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v21.0.0...v22.0.0
[21.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v20.1.0...v21.0.0
[20.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v20.0.0...v20.1.0
[20.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v19.1.0...v20.0.0
[19.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v19.0.0...v19.1.0
[19.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v18.0.1...v19.0.0
[18.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v18.0.0...v18.0.1
[18.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v17.1.0...v18.0.0
[17.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v17.0.0...v17.1.0
[17.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v16.0.0...v17.0.0
[16.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v15.1.0...v16.0.0
[15.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v15.0.1...v15.1.0
[15.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v15.0.0...v15.0.1
[15.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v14.1.0...v15.0.0
[14.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v14.0.1...v14.1.0
[14.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v14.0.0...v14.0.1
[14.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v13.0.0...v14.0.0
[13.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v12.0.0...v13.0.0
[12.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v11.0.1...v12.0.0
[11.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v11.0.0...v11.0.1
[11.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v10.0.3...v11.0.0
[10.0.3]: https://github.com/fr0ster/mcp-abap-connection/compare/v10.0.2...v10.0.3
[10.0.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v10.0.1...v10.0.2
[10.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v10.0.0...v10.0.1
[10.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.4.2...v10.0.0
[9.4.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.4.1...v9.4.2
[9.4.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.4.0...v9.4.1
[9.4.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.3.4...v9.4.0
[9.3.4]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.3.3...v9.3.4
[9.3.3]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.3.2...v9.3.3
[9.3.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.3.1...v9.3.2
[9.3.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.3.0...v9.3.1
[9.3.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.2.2...v9.3.0
[9.2.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.2.1...v9.2.2
[9.2.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.2.0...v9.2.1
[9.2.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.1.0...v9.2.0
[9.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v9.0.0...v9.1.0
[9.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v8.1.0...v9.0.0
[8.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v8.0.1...v8.1.0
[8.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v8.0.0...v8.0.1
[8.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v7.0.0...v8.0.0
[7.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v6.1.0...v7.0.0
[6.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v6.0.0...v6.0.1
[6.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v6.0.1...v6.1.0
[6.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v5.0.0...v6.0.0
[5.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v4.0.0...v5.0.0
[4.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v3.0.0...v4.0.0
[3.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.10.2...v2.0.0
[1.10.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.10.1...v1.10.2
[1.10.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.9.1...v1.10.0
[1.9.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.7.0...v1.9.0
[1.7.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.5.1...v1.7.0
[1.5.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.4.2...v1.5.1
[1.4.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.1.0...v1.4.0
[1.1.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.8...v1.0.0
[0.2.8]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.15...v0.2.0
[0.1.15]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/fr0ster/mcp-abap-connection/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/fr0ster/mcp-abap-connection/releases/tag/v0.1.2
