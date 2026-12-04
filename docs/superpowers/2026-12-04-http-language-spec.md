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
list `language`. `docs/SCOPE.md` item 3: each request carries the configured language. CHANGELOG
entry, dated. No migration note: a config could not state a language on HTTP before.

## 3. The value form (open question 1)

The configured value is passed as it is; the consumer states what SAP accepts. The documented
form is the two-letter ISO code: measured to switch on HTTP, and the form RFC destinations state
today (`EN` in the RFC examples and checks). A one-letter SAP key is not mapped; on HTTP it does
not switch the language (measured), which the docs of every package say in one line. One
configured value serves whichever wire the destination takes, since a destination has one wire.

## 4. A reopened session (open question 2)

Follows from 2: the reopened session's first request (the CSRF fetch) and the request that opens
its stateful context are dressed, so they carry the language, and the reopened context runs in
it. A test proves it (section 7).

## 5. `@mcp-abap-adt` server packages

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
required over RFC, sent on every request over HTTP when stated; also the master language of
created objects": `server-runtime/src/stdio/launcher.ts` help, `coreParameters.ts`
(`DESTINATION_KEY_HELP.language`), `docs/user-guide/CLI_OPTIONS.md`,
`docs/user-guide/CLIENT_CONFIGURATION.md`, `docs/user-guide/AUTHENTICATION.md`, `README.md`,
`docs/installation/*` where they say RFC only, and `tests/test-config.yaml.template`
(`language:`). CHANGELOG entry, dated, with a note for HTTP destinations that already state
`SAP_LANGUAGE`: their answers (messages, texts, descriptions) now come in that language; to keep
the user's own language on reads, remove it and give a create its language per call.

## 6. Release order

1. `@mcp-abap-adt/interfaces-auth-sap` 4.1.0.
2. `@mcp-abap-adt/connection` 25.3.0, depending on `interfaces-auth-sap` `^4.1.0`.
3. `@mcp-abap-adt` server packages (the lib, `server-runtime`, the server packages), next minor,
   depending on `connection` `^25.3.0` and `interfaces-auth-sap` `^4.1.0`.

No change in `auth-broker` (it does not carry the HTTP config), `auth-stores` (it already reads
`language` into the means) or `adt-clients` (its create keeps sending its own `sap-language`, which
the wire now leaves as it is). Each release waits for the one before it on the registry.

## 7. Tests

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
- the constructor refuses `''`, `'R\r\nX: y'` and `'E\n'` with fixed words that do not contain
  the value; `createConnection` passes the config's `language` to the wire.

Each rule is proved load-bearing: removed, its test goes red.

**connection, live** — `src/__tests__/httpLanguage-live.test.ts`, gated by `SAP_ENV_FILE` and
two variables of that file, `SAP_TEST_LANGUAGE` and `SAP_TEST_OTHER_LANGUAGE` (two languages the
system has installed, two-letter); skipped with its reason in the title otherwise. A freestyle
data preview whose answer shows the logon language (`DD02T` restricted to `DDLANGUAGE =
@SY-LANGU`; the plan verifies the statement on the system first and, if the host variable is
refused, uses a read whose answer carries a DDIC text in the logon language) answers in
`SAP_TEST_LANGUAGE` on a stateless request and in a stateful context; a second request inside
that context naming `SAP_TEST_OTHER_LANGUAGE` still answers in `SAP_TEST_LANGUAGE`; the
context is unlocked and the connection disconnected at the end.

**server, unit.** `httpSettingsOf` / `readSettings`: an HTTP destination with `SAP_LANGUAGE`
from each source (CLI, process env, `.env`, service key, YAML) has that `language` in its
settings, by rank; none stated, no `language` key.

**server, live** — gated by a new test-config section `http_language` (`language`,
`other_language`: two languages the system has installed; empty skips it):

- stateless: `GetSqlQuery` with the statement above answers in `language`;
- stateful: an update of a shared test object (lock, write, unlock) succeeds under `language`;
  the language of the context itself is proved in connection's live suite, since no handler reads
  inside a stateful context.
