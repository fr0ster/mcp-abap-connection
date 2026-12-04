# Spec: the destination's logon language on every HTTP request

Answers to `2026-12-04-http-language-goal.md`. Its "Holds throughout" bind every point below.

## Measured facts this rests on

On an on-premise S/4HANA system (installed languages EN, RU):

- `sap-language`, as a header or as a URL parameter, applies to its own stateless request; the
  next request without it runs in the user's SU01 language. Sent at logon only, it does not hold.
- A stateful context keeps the language of its first request (the `LOCK` opens it); a later
  `sap-language` inside the context is ignored.
- Discovery (`/sap/bc/adt/core/discovery`, `/sap/bc/adt/discovery`), version lists and the
  quick-fix evaluation answer `200` with the header.
- `RU` switched the language; the one-letter SAP key `R` did not.
- A text with no version in the stated language falls back to the system's secondary language.

## 1. `@mcp-abap-adt/interfaces-auth-sap` 4.1.0

`ISapHttpConfig` (`packages/interfaces-auth-sap/src/sap/ISapConfig.ts`):

```ts
/**
 * The logon language, sent as the `sap-language` header on every request.
 * SAP takes the two-letter ISO code (`EN`, `DE`); the value is passed as it is.
 * Absent: nothing is sent, and SAP answers in the user's own language.
 */
language?: string;
```

replacing `language?: never`. `ISapRfcLogon.language: string` is unchanged. An added optional
field: a minor. `src/__typechecks__/rfcAddressTypes.ts`: the two `@ts-expect-error HTTP takes no
language` cases become cases that compile; a case that `language: 42` does not. README: the
bullets "`saprouter` and `language` are RFC only" and the overview line say that `language` is
optional on HTTP and required on RFC. CHANGELOG entry, dated.

## 2. `@mcp-abap-adt/connection` 25.3.0

**The option.** `HttpTransport`'s `options` gain `language?: string`; `httpAddress()`
(`createConnection.ts`) passes `spec.config.language` when the config states one. Hand-built HTTP
transports take it the same way. `sapConfigSignature` already includes `language`; unchanged.

**The value check.** The transport's constructor refuses a `language` that is empty or holds a
control character (CR and LF among them) with a `TypeError` in fixed words that do not echo the
value. That is a value rule the type cannot express; nothing else is checked: no case folding,
no trimming, no length rule, no mapping. RFC is untouched: an RFC config's `language` goes to the
SDK's `lang` as today (`rfcParamsFrom`).

**One place for the header.** `languageHeaders(): Record<string, string>` beside
`clientHeaders()` in `HttpTransport.ts`: `{ 'sap-language': language }` when one is set, else `{}`.
It is added in exactly the two places every request passes through:

- `dress()` — every dressed request: stateless requests, the request that opens a stateful
  context and every request inside it, the CSRF fetch (`establish()` sends through `send()`), the
  first request after `connect()`, the cloud preflight, `resume()`'s request, and every request
  of a session reopened after a lost one (the same transport, or the one `withCheckRelogon`
  rebuilds from the same spec).
- `sendLogoff()` — the detached goodbye, which is not dressed: beside `clientHeaders()`, on the
  on-prem ICF logoff and both cloud logoffs.

So `LegacyOnPremHttpTransport`, `OnPremHttpTransport` and `CloudHttpTransport` send it alike.

**A request's own language wins for that request.** When the fixed request names `sap-language`
— a header in any letter case, or a query parameter of its URL, the name compared trimmed and in
any case, read the way `refuseAnotherClient()` reads `sap-client` — the wire adds none, and the
request goes out with its own value as it was written. This keeps an object create's
`sap-language` and a URL SAP itself linked that carries one. Unlike the client, another language
is not refused: it is a property of one request, not another logon. Inside a stateful context
SAP keeps the context's first language, so a request there that names another one does not
change it; the wire neither refuses nor works around it. The README states this.

**Not sent.** No `Accept-Language`. Nothing in the URL. The `sap-usercontext` cookie stays
`sap-client=<n>` only. No language is defaulted: with none set the wire sends no `sap-language`
of its own, exactly as today.

**Docs.** README: beside "The client is the wire's", a paragraph "The language is the wire's"
(what is sent, when, the per-request override, the stateful rule, the two-letter form, SAP's
fallback for a text with no version in the language). `docs/USAGE.md`: the transport options
list `language`. `docs/SCOPE.md` item 3 gains "each request carries the configured language".
CHANGELOG entry, dated. No migration note: a config could not state a language on HTTP before.

## 3. The value form (open question 1)

The configured value is passed as it is; the consumer states what SAP accepts. The documented
form is the two-letter ISO code: measured to switch on HTTP, and the form RFC destinations state
today (`EN` in the RFC examples and checks). A one-letter SAP key is not mapped; on HTTP it does
not switch the language (measured), which the docs of every package say in one line. One
configured value serves whichever wire the destination takes, since a destination has one wire.

## 4. A reopened session (open question 2)

Follows from 2: the reopened session's first request (the CSRF fetch) and the request that opens
its stateful context are dressed, so they carry the language, and the reopened context runs in
it. A test proves it (section 9).

## 5. A write's own language: creates and changes

**Today** the write language (`IAdtSystemContext.masterLanguage` in interfaces-adt; in the
server: the HTTP/SSE request header `x-sap-language`, else the destination's `SAP_LANGUAGE`, else
the process's, `requestSystemResolution.ts:316-319`, handed over in `clients.ts:111-120`) reaches
SAP only on creates: `createRequestHeaders` (adt-clients `utils/requestHeaders.ts:33-44`) adds
`sap-language` to the create POST of every object type (23 `create.ts` files and
`AdtService.ts:1091`). Updates are built with `updateRequestHeaders` (`requestHeaders.ts:92-111`,
38 files) and carry no language, so a change of an object's texts is stored in whatever language
the logon has.

**Target.** The write language goes on every change of an object as well:
`updateRequestHeaders(headers, ifMatch, charset, language: string | undefined)` adds
`sap-language` when `language` is given, as `createRequestHeaders` does (one helper,
`givenLanguage`). The parameter is required (`string | undefined`), so the compiler names every
caller; each passes `this.systemContext.masterLanguage`. That covers every request built with
`updateRequestHeaders`: source and metadata `PUT`s of every object type, the text-element `PUT`
(`textElements/requests.ts:97-102`) and the message-class message `PUT`
(`AdtMessageClassMessage.ts:409-412`). Not covered: reads, `LOCK`/`UNLOCK`, activation, checks,
deletes, and the transport request's own `PUT` (`transport/objects.ts`), which changes no object's
texts. No per-call language is added to changes (the goal leaves a per-call language out); a
create keeps its `master_language`. interfaces-adt: the doc of `masterLanguage` in
`IAdtClientOptions` becomes "the language of writes: sent as `sap-language` on a create and on
every change of an object", no type change.

**How it meets the destination rule.** A destination's language goes on every request (2); a
write's own `sap-language` wins for that write (2, "A request's own language"). For a destination
both are the same value, from `SAP_LANGUAGE`. For a connection the HTTP/SSE servers build from
`x-sap-url` headers there is no destination language: `x-sap-language` stays the write language
only, and reads run in the user's language.

**A write under a lock.** The `LOCK` opens the stateful context and fixes its language: the
destination's, or with none the user's. The write itself is not in that context: adt-clients sends
only `LOCK` and `UNLOCK` stateful (connection `AbstractAbapConnection.ts:1529-1532,1615`), and a
non-stateful request goes without `sap-contextid` (`HttpTransport.ts:253,1007`), as its own
request with the lock handle in its URL. So SAP applies the write's own `sap-language` to it, and
the context's language governs only the `LOCK` and `UNLOCK` answers. Over RFC nothing changes: a
stateless write in another language runs on a conversation in that language, a stateful request
in another language is refused (`RfcTransport.ts:653-663`).

**Docs.** mcp-abap-adt: the `x-sap-language` lines of `server-runtime/src/http/launcher.ts:81` and
`server-runtime/src/sse/launcher.ts:84`, `requestContext.ts:17` and the user guide say "the language
of writes: created objects and changes of an object". adt-clients README and CHANGELOG.

## 6. Client

**What holds today** (`HttpTransport.ts`, read, nothing sent):

- Every dressed request — stateless, stateful-opening, inside a context, the CSRF fetch
  (`establish()` → `send()`, :822), the first request after `connect()`, the cloud preflight
  (`CloudHttpTransport.ts:98`), `resume()`'s request (:626), every request of a reopened session
  (`forgetSession()` then the same path; `withCheckRelogon` rebuilds from the same spec) — gets the
  `sap-client` header from `clientHeaders()` (:755-757), put in after the caller's headers with any
  caller spelling removed (:984-986), so it always wins; and the `sap-usercontext=sap-client=<n>`
  cookie from `clientCookie()` (:767-771), merged last (:996-1001), so the first request, before any
  answer, names the client. A request naming another client (header, query, `params`, cookie) is
  refused before sending (`refuseAnotherClient`, :1022-1096).
- The logoff, not dressed, sends `clientHeaders()` (:1265) and the jar's cookies.
- `ingest()` overwrites the jar's `sap-usercontext` with `sap-client=<n>` after every answer that
  set cookies, when a client is configured (:544-550), because SAP answers it with the system
  default client.

**The cookie and the language.** The overwrite drops whatever else SAP put in `sap-usercontext`,
a `sap-language` included (whether SAP puts one there is not measured; the public format is
`sap-language=XX&sap-client=NNN`). With a client configured the cookie therefore never carries a
language, and the `sap-language` header alone states it; the cookie and the header cannot
contradict each other. With no client configured the jar keeps SAP's `sap-usercontext` as it came,
a language in it included, beside the header; which one ICF ranks first is not measured, and the
live suite checks that case (section 9).

**Defects found:** none. Every request kind the spec lists carries the configured client in the
header and the cookie, and no cookie contradicts the header.

## 7. `@mcp-abap-adt` server packages

`server-runtime/src/stdio/auth/brokerFactory.ts`: `httpSettingsOf(authType, url, client,
language)` adds `language` when `keys.language` is set; `readSettings()` passes it. `keys` are
`effectiveDestinationKeys`, which already rank every source of a destination's language — CLI
`--language`, process `SAP_LANGUAGE`, the destination's `.env` `SAP_LANGUAGE`, the service key's
`abap.language` / `language` (through the store's means), then YAML `language` — trimmed, a blank
one unset. One place, nothing defaulted. `checkDestinationStatement` already admits `language` on
HTTP (it is not an RFC address key); unchanged. `systemContextFor()` keeps setting
`masterLanguage` from the same value, so a create and every other request use one language.

The startup summary shows `Language` for an HTTP destination that states one, as it does for RFC
(`displayAddressOf`).

**Docs.** `SAP_LANGUAGE` / `--language` / YAML `language` are described as "the logon language:
required over RFC, sent on every request over HTTP when stated; also the language of writes:
created objects and changes": `server-runtime/src/stdio/launcher.ts` help, `coreParameters.ts`
(`DESTINATION_KEY_HELP.language`), `docs/user-guide/CLI_OPTIONS.md`,
`docs/user-guide/CLIENT_CONFIGURATION.md`, `docs/user-guide/AUTHENTICATION.md`, `README.md`,
`docs/installation/*` where they say RFC only, and `tests/test-config.yaml.template`
(`language:`). CHANGELOG entry, dated, with a note for HTTP destinations that already state
`SAP_LANGUAGE`: their answers (messages, texts, descriptions) now come in that language; to keep
the user's own language on reads, remove it; creates and changes then take no language of their
own unless a create states one.

## 8. Release order

1. `@mcp-abap-adt/interfaces-auth-sap` 4.1.0, and `@mcp-abap-adt/interfaces-adt` next patch
   (the `masterLanguage` doc only).
2. `@mcp-abap-adt/connection` 25.3.0, depending on `interfaces-auth-sap` `^4.1.0`;
   `@mcp-abap-adt/adt-clients` next minor (changes carry the write language), depending on the
   patched `interfaces-adt`. Neither depends on the other's change.
3. `@mcp-abap-adt` server packages (the lib, `server-runtime`, the server packages), next minor,
   depending on `connection` `^25.3.0`, the new `adt-clients` and `interfaces-auth-sap` `^4.1.0`.

No change in `auth-broker` (it does not carry the HTTP config) or `auth-stores` (it already reads
`language` into the means). Each release waits for the ones it depends on to be on the registry.

## 9. Tests

**interfaces-auth-sap.** The typechecks above.

**connection** — `src/__tests__/httpLanguage.test.ts`, over the injected `httpClient`
(`helpers/httpClientStub.ts`), on each HTTP transport (on-prem, legacy, cloud):

- with `language: 'RU'`: the header is on a stateless request, the CSRF fetch, the first request
  after `connect()`, the request that opens a stateful context and one inside it, the cloud
  preflight, `resume()`'s request, and the logoff;
- with none set: no `sap-language` and no `Accept-Language` on any of them;
- a request with its own `sap-language: DE` header (and one spelled `SAP-Language`) goes out with
  `DE` alone; one with `?sap-language=DE` gets no header added and its URL unchanged;
- a session lost and reopened: the reopened session's CSRF fetch and its stateful-opening request
  carry the header; the same through `createConnection`'s `withCheckRelogon` rebuild;
- the `sap-usercontext` cookie is `sap-client=<n>` only;
- the client (section 6), with `client: '100'`: the `sap-client` header and the
  `sap-usercontext=sap-client=100` cookie are on each request kind listed in the first item and on
  the reopened session's requests; the logoff carries the header; after an answer whose
  `sap-usercontext` is `sap-language=RU&sap-client=000`, the next request's cookie is
  `sap-client=100` and its header `sap-client: 100`; a caller's `SAP-Client: 100` goes out once,
  as `sap-client`. Some of these exist (`clientFromFirstRequest.test.ts`); the new file adds the
  kinds they lack, not copies;
- the constructor refuses `''`, `'R\r\nX: y'` and `'E\n'` with fixed words that do not contain
  the value; `createConnection` passes the config's `language` to the wire.

Each rule is proved load-bearing: removed, its test goes red.

**connection, live** — `src/__tests__/httpLanguage-live.test.ts`, gated by `SAP_ENV_FILE` and
two variables of that file, `SAP_TEST_LANGUAGE` and `SAP_TEST_OTHER_LANGUAGE` (two languages the
system has installed, two-letter); skipped with its reason in the title otherwise. A freestyle
data preview whose answer shows the logon language (`DD02T` restricted to `DDLANGUAGE =
@SY-LANGU`, a statement freestyle data preview accepts, measured on an on-premise release) answers in
`SAP_TEST_LANGUAGE` on a stateless request and in a stateful context; a second request inside
that context naming `SAP_TEST_OTHER_LANGUAGE` still answers in `SAP_TEST_LANGUAGE`; the
context is unlocked and the connection disconnected at the end. Each answer also shows the
session's client (`@SY-MANDT` in the same statement), which equals the env file's `SAP_CLIENT`.
One stateless read on a connection given no client shows the language holds beside SAP's own
`sap-usercontext` (section 6).

**adt-clients, unit.** Every member built with `updateRequestHeaders` sends `sap-language` when its
system context has a language and none when it has none (one table test over the members, as the
create headers are tested today); a create keeps its own language over the context's.

**server, unit.** `httpSettingsOf` / `readSettings`: an HTTP destination with `SAP_LANGUAGE`
from each source (CLI, process env, `.env`, service key, YAML) has that `language` in its
settings, by rank; none stated, no `language` key.

**server, live** — gated by a new test-config section `http_language` (`language`,
`other_language`: two languages the system has installed; empty skips it):

- stateless: `GetSqlQuery` with the statement above answers in `language`, and its
  `@SY-MANDT` is the destination's client;
- stateful: an update of a shared test object (lock, write, unlock) succeeds under `language`;
  the language of the context itself is proved in connection's live suite, since no handler reads
  inside a stateful context.
