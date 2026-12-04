# Goal: the destination's logon language on every HTTP request

## Goal

When a destination states a logon language, every HTTP request a connection sends carries it, as
the `sap-language` header. SAP then answers in that language: texts, messages, descriptions,
dump views. A destination that states no language behaves as today, in the user's own language.

## Why

On HTTP the language a destination states reaches SAP only on an object create. Every other
request runs in the user's SU01 language, whatever the destination says. The same user then
gets answers in one language over RFC, where the logon carries the language, and another over
HTTP. Answers that depend on the language differ between users of one destination, as a report
showed when the row count of a data preview differed under one logon language.

SAP applies `sap-language` per request on a stateless request, and keeps the language of the
first request of a stateful context for the whole context. So a language sent once at logon does
not hold. It has to go on every request.

## What changes

- **The HTTP configuration may carry a language.** The HTTP connection settings accept the
  destination's logon language. Today the type forbids it.
- **The connection sends it.** Every HTTP request the connection sends carries
  `sap-language: <language>` when a language is set: stateless requests, the request that opens
  a stateful context, and every request inside it. With none set, no `sap-language` and no
  `Accept-Language` is sent.
- **The server passes the destination's language** to the connection on HTTP as it already does
  on RFC, from every source a destination's language comes from.

## Holds throughout

- **The header, never the URL.** The language goes as a request header. Request URIs stay
  exactly as built, because some ADT resources are found by their exact URI.
- **Nothing is guessed or defaulted.** No language stated means none sent. No ISO-to-SAP mapping
  of the stated value beyond what SAP accepts in `sap-language`.
- **One rule for every handler.** The language is a property of the connection, not of a tool or
  a call. No handler sets it.
- **A per-request language stays possible where it exists today.** An object create that names
  its own language keeps sending it for that request. Inside a stateful context it cannot change
  the context's language, as SAP fixes it at the context's first request. This is stated, not
  worked around.
- **RFC is unchanged.** The RFC logon already carries the language.
- **The `sap-usercontext` cookie is not used to carry the language.**

## Scope

- `@mcp-abap-adt/interfaces-auth-sap`: the HTTP configuration type admits a language.
- `@mcp-abap-adt/connection`: the HTTP transport sends the header.
- `@mcp-abap-adt` server packages: the destination's language reaches the HTTP connection.
- The auth-broker or other packages only where they carry the HTTP configuration.
- Docs of each package that describe the language.

## Out of scope

- A language per tool call or chosen by the model.
- Changing the language of an open stateful context.
- Translating answers, or texts SAP has no version of in the stated language. SAP's own fallback
  applies.
- The cause of the reported zero row count under one language on SAP_BASIS 751. It waits for the
  reporter's data.

## Open questions

- The value format. On a measured system `sap-language` switched with the two-letter ISO code
  (`RU`) and not with the one-letter SAP key (`R`); the RFC logon accepts what the destination
  states today. Whether the connection passes the configured value as it is, or the configuration
  states which form it holds.
- Whether a stateful session the connection reopens after a lost session carries the language on
  its first request, so that a reopened context keeps the destination's language.
