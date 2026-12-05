# Spec: the destination's logon language on every HTTP request

Answers to `2026-12-04-http-language-goal.md`. Its "Holds throughout" bind every point below.

## Measured facts this rests on

On an on-premise S/4HANA system (installed languages EN, RU):

- `sap-language`, as a header or as a URL parameter, applies to its own stateless request; the
  next request without it runs in the user's SU01 language. Sent at logon only, it does not hold.
- A stateful context keeps the language of its first request (the `LOCK` opens it); a later
  `sap-language` inside the context, header or cookie, is ignored.
- Discovery (`/sap/bc/adt/core/discovery`, `/sap/bc/adt/discovery`), version lists, the quick-fix
  evaluation and a freestyle data preview of `DD02T` restricted to `DDLANGUAGE = @SY-LANGU` answer
  `200` with the header.
- `RU` switched the language; the one-letter SAP key `R` did not.
- A text with no version in the stated language falls back to the system's secondary language.
- **Writes** (measured, and read in SAP's ADT resource classes): every ADT lock suppresses the
  original-language check, and ADT has no parameter for a write's language — only the logon
  language. A class description metadata `PUT` writes `SEOCLASSTX` in the logon language, while a
  read shows the original language first; a program title metadata `PUT` writes the inactive text
  pool and `TRDIRTI` in the logon language, discarded at activation. Source has no language. Text
  elements are read and written in the original language whatever is sent.
- **Header against URL:** when the header and `?sap-language=` disagree, the header wins,
  stateless and on a context's first request.
- **ADT batch:** SAP runs every part of an envelope in the envelope's language and ignores a
  part's own `sap-language`, header or URL.
- **The `sap-usercontext` cookie** (two runs): when it and the `sap-language` header disagree, the
  header wins, stateless and on a context's first request. A cookie naming a language with no
  header is honoured: the cookie is a fallback. SAP answers a request that carried the header
  with `Set-Cookie: sap-usercontext=sap-language=<used>&sap-client=<n>`; without a header it sets
  none, or `sap-client` only.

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

**The value contract.** One rule per entry point, each stated in its docs:

- A transport option is used as given. The constructor refuses, with a `TypeError` in fixed words
  that do not echo the value, one that is empty, has whitespace at either end, or holds a control
  character (CR and LF among them) — value rules the type cannot express. Nothing is trimmed,
  folded or mapped; a one-letter key passes (and does not switch the language, as documented).
- A destination's value is trimmed, a blank one unset, before it reaches the option (the server,
  section 7), so a destination never hits the refusal.
- A create's language keeps adt-clients' `givenLanguage` (trimmed, blank = none).

RFC is untouched: an RFC config's `language` goes to the SDK's `lang` as today (`rfcParamsFrom`).

**One place for the header.** `languageHeaders(): Record<string, string>` beside
`clientHeaders()` in `HttpTransport.ts`: `{ 'sap-language': language }` when one is set, else `{}`.
It is added in exactly the two places every request passes through:

- `dress()` — every dressed request: stateless requests, the request that opens a stateful
  context and every request inside it, the CSRF fetch and its fallback discovery request
  (`establish()` sends through `send()`), the first request after `connect()`, the cloud
  preflight, `resume()`'s request, every request the connection resends after a CSRF or 401
  renewal, and every request of a session reopened after a lost one (the same transport, or the
  one `withCheckRelogon` rebuilds from the same spec).
- `sendLogoff()` — the detached goodbye, which is not dressed (below).

So `LegacyOnPremHttpTransport`, `OnPremHttpTransport` and `CloudHttpTransport` send it alike.

**A request's own header wins for that request.** When the request carries a `sap-language`
header, in any letter case, the wire adds none and the request goes out with its own value, as
written. That is how a create's language and a metadata write's original language (section 5)
reach SAP. A `sap-language` in the URL query or in `params` overrides nothing: the wire adds its
header all the same, and the URI goes out exactly as built (a URL SAP itself linked keeps its
parameter). When the header and a URL parameter name different languages, the header wins,
stateless and on a stateful context's first request (measured: header `RU` with `?sap-language=EN`
ran in `RU`, and the reverse in `EN`). With no language configured and no header of the request's
own, a URI naming a language runs in it, as SAP's own parameter, unchanged by the wire. Another language is not refused: it is a
property of one request, not another logon. Inside a stateful context SAP keeps the context's
first language, so a request there that names another one does not change it; the wire neither
refuses nor works around it. The README states this.

**No language in a cookie.** SAP answers a request that named a language with a
`sap-usercontext` naming it, and honours that cookie on a later request without a header
(measured). Kept, a create's or a metadata write's language would silently become the language of
every later request when no destination language is set. So the wire never lets a `sap-language`
from a `sap-usercontext` cookie reach a request:

- `ingest()` removes the `sap-language` pair from the jar's `sap-usercontext` after every answer
  that set cookies, whatever the configuration, keeping its other pairs (read by splitting on `&`
  and `=`, no pattern); a cookie left empty is dropped. The existing overwrite with
  `sap-client=<n>` when a client is configured (`HttpTransport.ts:544-550`) stays.
- `dress()` removes the same pair from any `sap-usercontext` in the merged `Cookie` header, so a
  caller's or a credential's cookie carries none either.
- `resume()` seeds the jar through `ingest()`, and `sessionCookies()` reads the jar, so neither a
  handed session nor one handed out carries it.

How a cookie is read, the same way `refuseAnotherClient()` reads the client in it
(`HttpTransport.ts:1062-1083`): the cookie name trimmed and compared without case; its value split
on `&` into pairs, each pair's name the text before its first `=`, read through `URLSearchParams`
(so an encoded `sap%2Dlanguage` is the same name), trimmed and compared without case; the value
after the first `=` is kept whole, `=` included. Every `sap-language` pair is removed, repeated ones
too; the other pairs are kept verbatim, in order; a `sap-usercontext` left with no pair is dropped.

A request's language is therefore its own header, else the destination's header, else the user's
default — never a leftover cookie.

**The logoff** (`sendLogoff()`, on-prem ICF logoff, cloud logoff resource and cloud ICF
fallback alike). Its headers are built in this order: the snapshotted affinity; the context's
extra headers without any `authorization`, `sap-client` or `sap-language` name, in any letter
case; the snapshotted session headers; then `clientHeaders()` and `languageHeaders()`; then the
fixed `Accept`, request id, `sap-cancel-on-close` and `Cookie`. So the configured client and
language win over anything the context carried. The `Cookie` is the snapshot `logoffCookies()`
took before the first await (the jar without `sap-contextid`, its `sap-usercontext` already
`sap-client=<n>` when a client is configured and never holding a language); no client cookie is
built for the logoff.

**Not sent.** No `Accept-Language`. Nothing added to a URL. No language is defaulted: with none
set the wire sends no `sap-language` of its own, exactly as today.

**Docs.** README: beside "The client is the wire's", a paragraph "The language is the wire's"
(what is sent, when, the header-only override, the stateful rule, the cookie rule, the two-letter
form, SAP's fallback for a text with no version in the language). `docs/USAGE.md`: the transport
options list `language`. `docs/SCOPE.md` item 3 gains "each request carries the configured
language". CHANGELOG entry, dated; it names the cookie change as a fix (a language SAP set no
longer leaks into later requests). No migration note: a config could not state a language on
HTTP before.

## 3. The value form (open question 1)

The configured value is passed as it is; the consumer states what SAP accepts. The documented
form is the two-letter ISO code: measured to switch on HTTP, the form RFC destinations state today
(`EN` in the RFC examples and checks), and the form ADT metadata answers carry
(`adtcore:masterLanguage="EN"`). A one-letter SAP key is not mapped; on HTTP it does not switch the
language (measured), which the docs of every package say in one line.

## 4. A reopened session (open question 2)

Follows from 2: the reopened session's first request (the CSRF fetch) and the request that opens
its stateful context are dressed, so they carry the language, and the reopened context runs in
it. A test proves it (section 9).

## 5. Writes: in the object's original language

**The rule.**

| Request | `sap-language` it carries |
|---|---|
| Every read, `LOCK`, `UNLOCK`, activation, check, delete, search | the destination's (the wire's) |
| A create | the create's own language, which becomes the original (as today) |
| A metadata write: a `PUT` of the object's metadata document (it carries `adtcore:description`) | the object's original language |
| A source write | the destination's: source has no language |
| A text-element write | the destination's: SAP reads and writes the original language anyway |
| The transport request's `PUT` | the destination's (below) |

**The contract of a metadata write.** The original language comes from the object's metadata as
SAP returns it: the document a metadata read answers carries it as `adtcore:masterLanguage` on its
root. A caller that edits that document preserves the attribute. Changing an object's original
language is not an operation of a metadata update. The client does not verify the attribute
against SAP: it sends no extra read, and it takes the language the document states.

**Every writer, classified by the resource and the document it writes** (adt-clients
`packages/adt-clients/src/core/`, each a call of `updateRequestHeaders` today):

| Writer (file:line) | Resource | Body | Class |
|---|---|---|---|
| `shared/documentWrite.ts:37` `writeObjectDocument` | the object's URI, for 15 kinds: program, include, interface, class, function module, transformation, metadata extension, access control, DDL source, scalar function, service binding, service definition, table, behavior definition, structure (`Adt<Kind>.ts` `updateMetadata`) | the caller's document | metadata, read document |
| `domain/update.ts:49` | domain | the caller's document | metadata, read document |
| `dataElement/update.ts:43` | data element | the caller's document | metadata, read document |
| `tabletype/update.ts:47` | table type | the caller's document | metadata, read document |
| `package/update.ts:46` | package | the caller's document | metadata, read document |
| `messageClass/update.ts:46` | message class | the caller's document | metadata, read document |
| `messageClass/AdtMessageClassMessage.ts:412` | message class | the read message class rebuilt with one message changed (`buildMessageClassXml`, which writes the read `adtcore:masterLanguage`, `messageClass/xml.ts:121`) | metadata, read document |
| `functionGroup/update.ts:45` | function group | the caller's document | metadata, read document |
| `enhancement/update.ts:169` `updateEnhancementMetadata` | enhancement | the caller's document | metadata, read document |
| `scalarFunctionImplementation/updateMetadata.ts:24` | scalar-function implementation | the caller's document (in `source_code`) | metadata, read document |
| `authorizationField/update.ts:52` | authorization field | built from params (`buildAuthorizationFieldXml`) | metadata, built |
| `featureToggle/update.ts:33` | feature toggle | built from params (`buildFeatureToggleXml`) | metadata, built |
| `functionInclude/update.ts:55` | function include | built from params (`buildFunctionIncludeXml`) | metadata, built |
| `tableSettings/update.ts:47` | table technical settings (description of the table) | built from params (`tableSettingsDocument`) | metadata, built |
| `accessControl/update.ts:33`, `behaviorDefinition/update.ts:73`, `ddl/update.ts:39`, `metadataExtension/update.ts:59`, `scalarFunction/update.ts:29`, `scalarFunctionImplementation/update.ts:32`, `serviceDefinition/update.ts:37`, `transformation/update.ts:33`, `typeGroup/update.ts:29`, `featureToggle/updateSource.ts:27`, `functionGroup/update.ts:72`, `functionInclude/updateSource.ts:43`, `functionModule/update.ts:39`, `include/update.ts:28`, `interface/update.ts:39`, `program/update.ts:35`, `enhancement/update.ts:88` | `…/source/main` | source text | source |
| `class/update.ts:45`, `class/includes.ts:148`, `class/testclasses.ts:39`, `behaviorImplementation/update.ts:40` | the class source or a class include | source text | source |
| `structure/update.ts:34`, `appendStructure/update.ts:31`, `table/update.ts:37` | `…/source/main` | DDIC source (`ddlCode`, `source_code`, `ddl_code`) | source |
| `textElements/requests.ts:102` | text elements | the text pool part | text elements |
| `transport/update.ts:47` | transport request | the caller's document | transport |

The charset policy (`'dropped'`) and the media type decide nothing here: DDIC source writes drop
the charset too.

**adt-clients.** `utils/requestHeaders.ts` gains two helpers beside `updateRequestHeaders`:

- `originalLanguageHeaders(headers, ifMatch, charset, original: string)`: `updateRequestHeaders`
  plus `sap-language: original`. The **built** writers take the original language as a required
  option `originalLanguage` of their `updateMetadata` (static: the compiler names every caller);
  the caller states it from its read of the object. Their documents are unchanged.
- `metadataWriteHeaders(headers, ifMatch, charset, document: string)`: reads the original language
  from the document and calls `originalLanguageHeaders`. Used by every **read-document** writer.

Reading it is a runtime check, since the document is a string from outside the type system, and is
specified apart from the transport option's contract (2):

1. `XMLValidator.validate` of `fast-xml-parser` (the package's parser) first: a malformed
   document or a repeated attribute (which the parser would collapse) is refused. It accepts more
   than one root (`'<a/><b/>'` validates), so that is checked in step 2;
2. then `XMLParser` with `preserveOrder: true`, `ignoreAttributes: false`, `trimValues: false`
   (it trims attribute values by default: `" EN "` would read `EN`) and
   `parseAttributeValue: false` (no coercion). Of the top-level nodes, the XML declaration,
   processing instructions, comments and whitespace-only text are skipped; exactly one element
   must remain — none or two (`'<a/><b/>'`) is refused, as is any other text there. The parser
   drops text after the root (`'<a/>text'` parses as `a` alone), so step 2 also scans the raw
   string in plain code: past the root element's end (found by tracking the root's name, its
   nested elements, quoted attribute values, comments, CDATA sections and processing
   instructions) only whitespace, comments and processing instructions may follow; anything else
   is refused;
3. on that root: `adtcore:masterLanguage`, with the prefix `adtcore` declared on the root as
   `http://www.sap.com/adt/core` — the form SAP writes; another prefix is not resolved and counts
   as absent;
4. its value, as preserved, must be exactly two ASCII letters, sent as given: the form SAP returns
   and HTTP honours. Absent, empty, whitespace, one letter (measured not to switch) or anything else → the
   write is refused before anything is sent, in fixed words naming `adtcore:masterLanguage`. The
   destination's language is never substituted.

The built writers' `originalLanguage` passes the same value rule (step 4).

**Where the option is declared** (interfaces-adt). The existing mechanism for an option one
implementation requires, `AdtRequiredUpdateOptions<TRequiredOptions>` over `AdtUpdateOptionKey`
(`IAdtCapabilities.ts:79-87`), carries it:

- `AdtUpdateOptionKey` becomes `'source' | 'originalLanguage'`, documented: "the object's original
  language, sent as the write's `sap-language`; two ASCII letters, from the object's metadata";
- `IAdtTableSettingsUpdatable` (`IAdtTableSettings.ts:330`) gains a third type parameter
  `TRequiredOptions extends AdtUpdateOptionKey = never`, its options intersected with
  `AdtRequiredUpdateOptions<TRequiredOptions>`, as `IAdtMetadataUpdatable` already is.

adt-clients declares it on the four: `AdtAuthorizationField`, `AdtFeatureToggle` and
`AdtFunctionInclude` implement `IAdtMetadataUpdatable<…, 'originalLanguage'>` and
`AdtTableSettings` implements `IAdtTableSettingsUpdatable<…, V, 'originalLanguage'>`; each
`updateMetadata` takes `options: { headers } & IAdtUpdateOptions & IAdtLockedWrite &
AdtRequiredUpdateOptions<'originalLanguage'>` (table settings: `IAdtTableSettingsUpdateOptions &
AdtRequiredUpdateOptions<'originalLanguage'>`). Their source `update` (feature toggle, function
include) does not take it. The server's `TableSettingsApi` (`adtClientContract.ts:709-723`) passes
`'originalLanguage'` as that parameter, so its handler must give it.

**A kind whose read document carries no `adtcore:masterLanguage`** has no metadata write through
this path: every write of it is refused, as above, and its README section says so. Measured to
carry it: program and class (on-premise). The plan reads the metadata of every other read-document
kind of the table on an on-premise system and on ABAP Cloud and records the result in the
adt-clients docs before the release; a kind that lacks it is listed there as not writable.

**The transport request's `PUT`** writes its description (`E07T`), which has no original language
and no translation: a transport is not a repository object. It keeps `updateRequestHeaders`, so
the destination's language goes on it, explicitly.

**Creates** are unchanged: `createRequestHeaders` with `createLanguage(config, systemContext)`.
`IAdtSystemContext.masterLanguage` stays the language of creates; in the server it comes from
`x-sap-language` on an HTTP/SSE request, else the destination's `SAP_LANGUAGE`, else the process's
(`requestSystemResolution.ts:316-319`). No interfaces-adt change. On a connection the HTTP/SSE
servers build from `x-sap-url` headers there is no destination language: reads run in the user's
language, creates in `x-sap-language`, changes in the original.

**A write under a lock.** The guarantee assumes the supported workflow, in which a metadata write
is sent stateless. The `LOCK` opens the stateful context in the destination's language (or the
user's); adt-clients sends only `LOCK` and `UNLOCK` stateful (connection
`AbstractAbapConnection.ts:1529-1532,1615`), and a non-stateful request goes without
`sap-contextid` (`HttpTransport.ts:253,1007`), as a request of its own with the lock handle in its
URL. So SAP runs it in the original language its header names (measured: a stateless metadata
`PUT` with a lock taken in another language answers `200`). The helpers do not force a request
stateless: a caller that sends a metadata write stateful runs it in the context's language, as
documented, and the live test asserts that the supported `PUT` carries neither the session-type
header nor `sap-contextid`.

**Batch writes** (adt-clients `batch/AdtBatchConnection.ts`: parts queued by `makeAdtRequest`
(:72-110), serialised into a multipart envelope `POST`ed to `/sap/bc/adt/communication/batch`
(:140-165), the envelope dressed by the wire like any request). Measured: SAP does not honour a
part's own `sap-language`, header or URL; every part runs in the envelope's language — the
envelope's header, else its URL, else the user's default — so the parts of one envelope cannot
differ. Writes follow it: a part naming `RU` in an `EN` envelope wrote the `EN` row of
`SEOCLASSTX`, and the reverse an `RU` row. Writes in a batch work: `LOCK` in a stateful envelope, a
metadata `PUT` with `?lockHandle=` in a stateless one, `UNLOCK` stateful (envelope `202`, parts
`200`).

So the envelope carries the language:

- **A part's language** is the `sap-language` header its request carries (any letter case): a
  create's, or a metadata write's original. `makeAdtRequest` records it on the queued part
  (`Pending.language: string | undefined`) and removes the header from the part's own headers,
  where SAP ignores it.
- **Envelopes split at a language change, never reorder.** `execute()` already takes the longest
  run of consecutive parts with the same envelope key (:142-146) and sends it, so no part moves
  past another. The key becomes the pair (session key, language): a run ends where either changes,
  and the next envelope starts there. A `LOCK` → metadata `PUT` → `UNLOCK` of one object is three
  envelopes in order (they were already split by session mode); two metadata writes of objects with
  different originals, queued one after another, become two envelopes in queue order.
- **The envelope's header** is the run's language when it has one: the envelope request carries
  `sap-language: <language>`, which the wire leaves as it is (a request's own header wins, 2).
  A run of parts with no language of their own sends no header, and the wire adds the
  destination's.
- **No bound on the number of envelopes.** The bound of 100 envelopes per `execute()`
  (`AdtBatchConnection.ts:140-141`) is removed: splitting by language could reach it where
  splitting by mode did not, and a batch stopped by it would be left half applied. The invariant
  instead: every envelope consumes at least one pending part; execution ends when the queue and
  the follow-up work its parts record are exhausted, so it ends when the callers' follow-up work is
  finite (a continuation that keeps enqueueing keeps the batch running, as it is the caller's). An
  envelope that would take no part is refused as a programming error, before anything is sent. There
  is no envelope-count limit. Nothing else changes: the settlement of each part from its
  envelope's answer and the follow-up recording between envelopes.

**Over RFC** the wire is unchanged and already does what B needs: a non-stateful request naming a
`sap-language` runs on a conversation logged on in that language — the kept stateless one when its
language is the same, else one of its own closed after the call (`RfcTransport.ts:43-53,680-695`);
a stateful request naming another language is refused (`:653-663`), and the `LOCK`/`UNLOCK` name
none. So a metadata write over RFC runs with `sy-langu` = the original, like over HTTP. Whether
SAP accepts the lock handle from that other conversation is proved by the RFC live case (9).

**Docs.** adt-clients README (the rule table, the metadata-write contract, the kinds not writable)
and `docs/usage/MIGRATION-50.0.md`: a metadata write now sends the document's original language
and refuses a document without a valid `adtcore:masterLanguage` before sending; a document read
from SAP already carries it, so a consumer that edits what it read changes nothing; a consumer that
builds its own XML adds `adtcore:masterLanguage="<original>"` (with `xmlns:adtcore` on the root);
the four built writers' `updateMetadata` require the option `originalLanguage`; a batch is split
at each change of language into as many envelopes as it needs — the former bound of 100 envelopes
per `execute()` is gone.
CHANGELOG. mcp-abap-adt: the `x-sap-language`
lines (`server-runtime/src/http/launcher.ts:81`, `server-runtime/src/sse/launcher.ts:84`) and the
user guide say "the original language of created objects; changes go in each object's original
language".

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
- The logoff, not dressed, sends `clientHeaders()` (:1265) and the snapshotted jar cookies.
- `ingest()` overwrites the jar's `sap-usercontext` with `sap-client=<n>` after every answer that
  set cookies, when a client is configured (:544-550), because SAP answers it with the system
  default client.

**The cookie and the language** (measured, see the facts above). The header wins over the cookie;
the cookie is honoured when no header is sent; SAP sets a cookie naming the language a header
named. With a client configured, today's overwrite already drops SAP's language from the cookie.
With no client configured, today's jar keeps it, so after a create in another language every later
request without a header ran in that language: a defect, fixed by the cookie rule of section 2,
which strips the language in every configuration.

**Defects found:** the leftover-language cookie with no client configured (above). The client
itself: none — every request kind the spec lists carries the configured client in the header and
the cookie. The logoff's precedence is tightened in section 2 (the context's extra headers can no
longer replace the client), though the connection's own context carries only
`sap-adt-connection-id` today.

## 7. `@mcp-abap-adt` server packages

`server-runtime/src/stdio/auth/brokerFactory.ts`: `httpSettingsOf(authType, url, client,
language)` adds `language` when `keys.language` is set; `readSettings()` passes it. `keys` are
`effectiveDestinationKeys`, which already rank every source of a destination's language — CLI
`--language`, process `SAP_LANGUAGE`, the destination's `.env` `SAP_LANGUAGE`, the service key's
`abap.language` / `language` (through the store's means), then YAML `language` — trimmed, a blank
one unset. One place, nothing defaulted. `checkDestinationStatement` already admits `language` on
HTTP (it is not an RFC address key); unchanged. `systemContextFor()` keeps setting
`masterLanguage` from the same value. `credentialFromHeaders()` (`x-sap-url` connections) is
unchanged: no destination, no connection language.

**The built writers in the server.** Of the four, the server calls `updateMetadata` only on table
settings: it has no authorization-field or feature-toggle handler, and its function-include
handler writes the source (`update`), which takes no original language. The table-settings path:

- `handleUpdateTableSettings.ts` reads the settings under the lock, right before the write
  (`patchOnPrem` / `patchCloud`, :315-401), into a typed reading (adt-strategies
  `results/tableSettings.ts`), and `patchStep` (:286-313) keeps `description`, `settings` and
  `etag` (`Patched`, :275-279). The reading gains `originalLanguage?: string`, read from the
  root's `adtcore:masterLanguage` with the value rule of step 4 (absent when the document carries
  none); `Patched` gains `originalLanguage: string`; `patchStep` takes it beside the ETag and
  passes it to `updateMetadata` as the option.
- If the settings document carries none (the plan measures it on both platforms), the handler
  reads the table's own metadata (`getTable().readMetadata`, whose `adtcore:masterLanguage` is the
  original of the description the settings carry, the table's) and passes that. When: the
  lock-owning paths (`patchOnPrem`, `patchCloud`) read the settings after taking the lock, so the
  fallback read happens there too — under the lock, as a stateless read, before the `PUT`; the
  already-locked path (`patchTableSettingsUnderLock`, which receives a held handle) does the same.
  The read is stateless, so it does not touch the stateful context or its language, and the
  destination's language is never substituted.
- Neither gives a valid value → `patchStep` refuses, step `patch`, in fixed words ("the object's
  original language could not be read; nothing was written"), before any `PUT`.
- The same code serves both variants (`onprem`, `cloud`) and the already-locked path
  (`patchTableSettingsUnderLock`, :403, called from `handleUpdateUnderLock.ts:715`).

No tool parameter is added.

The startup summary shows `Language` for an HTTP destination that states one, as it does for RFC
(`displayAddressOf`).

**Docs.** `SAP_LANGUAGE` / `--language` / YAML `language` are described as "the logon language:
required over RFC, sent on every request over HTTP when stated; also the original language of
created objects; a change goes in the object's original language":
`server-runtime/src/stdio/launcher.ts` help, `coreParameters.ts` (`DESTINATION_KEY_HELP.language`),
`docs/user-guide/CLI_OPTIONS.md`, `docs/user-guide/CLIENT_CONFIGURATION.md`,
`docs/user-guide/AUTHENTICATION.md`, `README.md`, `docs/installation/*` where they say RFC only,
and `tests/test-config.yaml.template` (`language:`). Before the release, every affected repository
is searched for "RFC only", `masterLanguage`, `SAP_LANGUAGE` and `x-sap-language` descriptions.
CHANGELOG entry, dated, with notes: HTTP destinations that already state `SAP_LANGUAGE` now get
every answer (messages, texts, descriptions) in it — to keep the user's own language on reads,
remove it; every consumer, HTTP or RFC, now writes a title or description in the object's
original language, where it was written in the logon language before.

## 8. Release order

Versions as of today, subject to releases in between:

1. `@mcp-abap-adt/interfaces-auth-sap` 4.1.0 (minor: an added optional field) and
   `@mcp-abap-adt/interfaces-adt` 34.4.0 (minor: `AdtUpdateOptionKey` gains a member, and
   `IAdtTableSettingsUpdatable` gains a type parameter defaulting to `never`; every existing use
   compiles unchanged, and nothing becomes required unless an implementation names it; only code
   that switched exhaustively over `AdtUpdateOptionKey` sees the new member, which the CHANGELOG
   states).
2. `@mcp-abap-adt/connection` 25.3.0 (minor: an added option; the cookie change is a fix),
   depending on `interfaces-auth-sap` `^4.1.0`; and `@mcp-abap-adt/adt-clients` 50.0.0 (major: a
   metadata write refuses a document it accepted before, and four `updateMetadata` members require a
   new option; migration note in 5) with `@mcp-abap-adt/adt-strategies` 0.31.0 (the table-settings
   reading's `originalLanguage`), both on `interfaces-adt` `^34.4.0`. Neither depends on
   connection's change.
3. `@mcp-abap-adt/lib` and `@mcp-abap-adt/server-runtime` 26.6.0, then the server packages, in the
   repository's dependency order, depending on `connection` `^25.3.0`, `adt-clients` `^50.0.0`,
   `adt-strategies` `^0.31.0`, `interfaces-adt` `^34.4.0` and `interfaces-auth-sap` `^4.1.0`. A minor: no tool's schema changes, no option is removed, and
   the lib re-exports no adt-clients type (no `export … from '@mcp-abap-adt/adt-clients'` in its
   `src`), so adt-clients' major does not reach its public API; its behaviour changes are additions
   stated in its CHANGELOG (section 7).

No change in `auth-broker` (it does not carry the HTTP config) or `auth-stores` (it already reads
`language` into the means). Gates, per release: every dependency range resolves
on the registry (the ones it depends on published first); published manifests declare semver
ranges only, no `file:`/`link:`/`workspace:`; the lockfile holds no `"link": true` outside the
repo's own workspace siblings and nothing not resolved from the registry; after publishing, a
clean install from the registry outside the repository proves it installs.

## 9. Tests

**interfaces-auth-sap.** The typechecks above.

**connection** — `src/__tests__/httpLanguage.test.ts`, over the injected `httpClient`
(`helpers/httpClientStub.ts`), on each HTTP transport (on-prem, legacy, cloud):

- with `language: 'RU'`: the header is on a stateless request, the CSRF fetch and its fallback
  after a `404`, the first request after `connect()`, the request that opens a stateful context
  and one inside it, the cloud preflight, `resume()`'s request, a request resent after a CSRF
  renewal and after a 401 relogon, and every logoff variant (on-prem ICF, cloud resource, cloud
  ICF fallback);
- with none set: no `sap-language` and no `Accept-Language` on any of them;
- a request with its own `sap-language: DE` header (and one spelled `SAP-Language`) goes out with
  `DE` alone; one with `?sap-language=DE` in its URL, and one with it in `params`, go out with
  their URI unchanged and the header `RU`;
- the logoff, with a context whose extra headers carry `SAP-Client: 999` and `sap-language: DE`,
  goes out with the configured client and language and the snapshotted cookies;
- a session lost and reopened: the reopened session's CSRF fetch and its stateful-opening request
  carry the header; the same through `createConnection`'s `withCheckRelogon` rebuild;
- the cookie rule, with and without a configured client: after an answer setting
  `sap-usercontext=sap-language=RU&sap-client=100`, the next request's `Cookie` holds no
  `sap-language` (with a client: `sap-usercontext=sap-client=100`; without: `sap-client=100`
  kept); a caller's `Cookie` with `sap-usercontext=sap-language=DE` goes out without it; a resumed
  session's cookies and `sessionCookies()` hold none; `SAP-Usercontext`, `SAP-Language=RU`,
  `sap%2Dlanguage=RU`, two `sap-language` pairs, a pair whose value holds `=`, and a cookie that
  held only `sap-language` (dropped);
- the client, with `client: '100'`: the `sap-client` header and the `sap-usercontext=sap-client=100`
  cookie on each request kind of the first item; a caller's `SAP-Client: 100` goes out once, as
  `sap-client`; a request naming client `200` is still refused with a language configured. Some
  of these exist (`clientFromFirstRequest.test.ts`); the new file adds the kinds they lack, not
  copies;
- the constructor refuses `''`, `' RU'`, `'R\r\nX: y'` and `'E\n'` with fixed words that do not
  contain the value, and accepts `'R'`; `createConnection` passes the config's `language` to the
  wire.

Each rule is proved load-bearing: removed, its test goes red.

**connection, live** — `src/__tests__/httpLanguage-live.test.ts`, gated by `SAP_ENV_FILE` and
two variables of that file, `SAP_TEST_LANGUAGE` and `SAP_TEST_OTHER_LANGUAGE` (two languages the
system has installed, two-letter); skipped with its reason in the title otherwise. The read is the
freestyle data preview of `DD02T` restricted to `DDLANGUAGE = @SY-LANGU`, also selecting
`@SY-MANDT`:

- stateless: it answers in `SAP_TEST_LANGUAGE`, and its client is the env file's `SAP_CLIENT`;
- stateful: the context is opened by a `LOCK` of a disposable `$TMP` program the test creates;
  the read is sent `stateful` while the session is stateful, and the test asserts (through its
  `httpClient`) that it carried the context's `sap-contextid`; it answers in
  `SAP_TEST_LANGUAGE`; a second such read naming `SAP_TEST_OTHER_LANGUAGE` in its header still
  answers in `SAP_TEST_LANGUAGE`; then `UNLOCK`, delete, disconnect;
- the leftover cookie: on a connection given no client and no language, a request with the header
  `SAP_TEST_OTHER_LANGUAGE`, then the read with no header, which answers in the user's default
  language (the env file states it as `SAP_TEST_USER_LANGUAGE`; the case is skipped, saying so,
  unless it differs from `SAP_TEST_OTHER_LANGUAGE`).

**adt-clients, unit.** `metadataWriteHeaders`: `sap-language` is the document's
`adtcore:masterLanguage`; refused before sending, with nothing sent: no attribute, an empty one,
`' EN'`, `'E'`, `'ENG'`, a repeated attribute (`adtcore:masterLanguage="EN"
adtcore:masterLanguage="RU"`), the attribute under another prefix, a malformed document, two roots;
`If-Match` and the charset handling unchanged beside it; also two self-closing roots
(`<a/><b/>` with the attribute on the first), a root followed by text, and a padded value
(`adtcore:masterLanguage=" EN "`), each refused. `originalLanguageHeaders` and the four
built writers: the argument's value rule. One table test over every row of the writer table in
section 5: each metadata writer sends its document's (or argument's) original, not the system
context's; each source writer (structure, append structure and table source among them), the
text-element write and the transport write send no `sap-language` of their own.

**Compile-only assertions** (`*.typecheck.ts`, adt-clients and interfaces-adt): `updateMetadata`
of authorization field, feature toggle, function include and table settings without
`originalLanguage` is a `@ts-expect-error`; with it, it compiles; the source `update` of feature
toggle and function include, and `updateMetadata` of a read-document kind (domain), compile without
it; `IAdtTableSettingsUpdatable<R, V>` (the default) does not require it,
`IAdtTableSettingsUpdatable<R, V, 'originalLanguage'>` does.

**adt-clients, batch unit** (over a recording connection): a part's `sap-language` header
(also `SAP-Language`) is removed from the part and carried by its envelope; parts queued
`[stateless none, stateless EN, stateless EN, stateless RU, stateless none]` go as four envelopes in
that order (none; EN with two parts; RU; none), each part answered from its own envelope; `LOCK`
(stateful, none) → metadata `PUT` (stateless, EN) → `UNLOCK` (stateful, none) as three envelopes in
order; an envelope of parts with no language carries no `sap-language` of its own; 150 queued
writes alternating between two originals send 150 envelopes in queue order, every part resolved
from its own envelope's answer; an envelope that would take no part (a broken key function,
forced in the test) is refused before anything is sent.

**server, unit — table settings.** On both variants and through `patchTableSettingsUnderLock`: the
`PUT` carries `sap-language` = the settings reading's `originalLanguage`; with none in the reading,
the table's metadata is read (stateless, under the lock, before the `PUT`) and its language used —
asserted on the lock-owning and the already-locked path alike; with neither, the step `patch`
refuses and no `PUT` is sent. (adt-strategies, unit: the reading's `originalLanguage` from a
document with, without and with an invalid attribute.)

**server, unit.** `httpSettingsOf` / `readSettings`: an HTTP destination with `SAP_LANGUAGE` from
each source (CLI, process env, `.env`, service key, YAML) has that `language` in its settings, by
rank; none stated, no `language` key. An `x-sap-url` connection's settings carry no `language`,
while its `x-sap-language` reaches a create's header.

**server, live** — gated by a new test-config section `http_language` (`language`: a language the
system has installed other than `original_language`, e.g. `RU`; `original_language`, e.g. `EN`;
empty skips it), on the HTTP destination, and again on the RFC destination when the RFC config is
present:

- the read: `GetSqlQuery` with the statement above answers in `language`, and its `@SY-MANDT` is
  the destination's client;
- the write: a disposable class created with `master_language` = `original_language`, under a
  destination stating `language`; its description updated (lock, metadata write, unlock), the test
  asserting through the wire log that the metadata `PUT` carried
  `sap-language: <original_language>` and neither the session-type header nor `sap-contextid`; then
  `SEOCLASSTX` for the class read with `GetSqlQuery`: the `original_language` row holds the new
  description and no `language` row exists — the original changed, no translation made;
- the batch write: the same class's description written again through an ADT batch (lock,
  metadata write, unlock as batch parts); `SEOCLASSTX` then holds the new text in the
  `original_language` row and still no `language` row; the class is deleted at the end.
