# The destination's logon language on every HTTP request — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every HTTP request carries the destination's logon language as the `sap-language` header, and a write of a language-dependent text goes in the object's original language.

**Architecture:** The language is a property of the HTTP wire (connection): one helper adds the header in `dress()` and `sendLogoff()`, a request's own header wins, and no language survives in the `sap-usercontext` cookie. adt-clients puts the object's original language on every metadata write as that request's own header (read from the document, or a required option for the four writers that build their XML) and splits a batch into envelopes at each change of language. The server passes the destination's language to the HTTP wire and gives table settings their original language.

**Tech Stack:** TypeScript, node:test, fast-xml-parser, four repositories released in order.

**Spec:** `docs/superpowers/2026-12-04-http-language-spec.md` (beside this plan; goal: `2026-12-04-http-language-goal.md`). Section numbers below (§2, §5 …) are the spec's.

## Global Constraints

- Releases: `@mcp-abap-adt/interfaces-auth-sap` 4.1.0, `@mcp-abap-adt/interfaces-adt` 34.4.0, `@mcp-abap-adt/connection` 25.3.0, `@mcp-abap-adt/adt-strategies` 0.31.0, `@mcp-abap-adt/adt-clients` 50.0.0, mcp-abap-adt (lib, server-runtime, server packages) 26.6.0.
- Dependencies from the registry only: no `file:`, `link:`, `workspace:`; a consumer builds only after its dependency is published.
- The header, never the URL: no request URI is changed; no `Accept-Language`; nothing defaulted when no language is stated.
- Value rule of a transport option: refuse `''`, whitespace at either end, any control character (CR, LF among them), with a `TypeError` in fixed words that do not echo the value; nothing trimmed or mapped; `'R'` passes.
- Value rule of an original language (§5 step 4): exactly two ASCII letters, as preserved, sent as given; refused in fixed words naming `adtcore:masterLanguage`; the destination's language is never substituted.
- A request's own `sap-language` header (any letter case) wins for that request; a URL or `params` `sap-language` overrides nothing.
- No regular expressions over a document or cookie: plain code (owner's rule).
- No timers, timeouts or step limits; the batch has no envelope-count bound.
- Docs are consumer-agnostic and updated with each change; every CHANGELOG entry dated; CHANGELOG never rewrites the past.
- Subagents never edit `CLAUDE.md` or `docs/SCOPE.md`: they propose the text in their report; the controller commits the owner-approved text.
- Never `git stash`, never `--no-verify`, never add `.superpowers/` to a commit.
- SAP access only by the controller: test user, one run at a time, ping and check the realm first, one logon per run, logoff in a `finally`, writes only to own `$TMP` objects deleted afterwards; a refused logon stops the run.

## Review Focus

1. A metadata document that starts with an XML declaration, a comment and whitespace before its root (as SAP answers) must be accepted — Task 9 test `accepts a declaration and comments before the root`.
2. The after-root scan must not end the root early on `>` or `</root>` inside a quoted attribute value, a comment or a CDATA section — Task 9 test `ignores markup inside quotes, comments and CDATA`.
3. A lowercase original (`en`) is two ASCII letters: accepted and sent as `en`, not upper-cased — Task 9 test `sends a lowercase original as given`.
4. A create's language set as a cookie by SAP with no destination language configured must not become the next read's language — Task 5 test `a create's language does not leak into the next request without a client` (connection) and the live leftover-cookie case (Task 8).
5. A debugger-endpoint batch (all parts stateful) still sends one envelope when no part names a language — Task 11 test `debugger batch without languages stays one envelope`.

---

## Phase A — interfaces (repo `mcp-abap-adt-interfaces`, branch `feat/http-language`, one PR)

### Task 1: `interfaces-auth-sap` 4.1.0 — HTTP config admits a language

**Files:**
- Modify: `packages/interfaces-auth-sap/src/sap/ISapConfig.ts:50` (`language?: never` → `language?: string` with the §1 doc comment verbatim)
- Modify: `packages/interfaces-auth-sap/src/__typechecks__/rfcAddressTypes.ts` (the two `@ts-expect-error HTTP takes no language` cases)
- Modify: `packages/interfaces-auth-sap/README.md`, `CHANGELOG.md`, `package.json` (4.1.0)

**Interfaces:** Produces `ISapHttpConfig.language?: string`.

- [ ] **Step 1:** In the typecheck file, turn the two expect-error cases into plain cases that compile with `language: 'EN'`, and add `// @ts-expect-error a language is a string` on an HTTP config with `language: 42`.
- [ ] **Step 2:** Run `npm run check` at the repo root. Expected: FAIL (unused `@ts-expect-error`/type errors).
- [ ] **Step 3:** Change the field and its doc comment as §1 states.
- [ ] **Step 4:** Run `npm run check`. Expected: PASS.
- [ ] **Step 5:** README: the "`saprouter` and `language` are RFC only" bullet and the overview line say `language` is optional on HTTP (sent as `sap-language` on every request; two-letter ISO code; a one-letter key does not switch it) and required on RFC. CHANGELOG `## [4.1.0] - <date>` Added. Version 4.1.0.
- [ ] **Step 6:** Commit `feat(interfaces-auth-sap): the HTTP config may state a language (4.1.0)`.

### Task 2: `interfaces-adt` 34.4.0 — the `originalLanguage` update option

**Files:**
- Modify: `packages/interfaces-adt/src/adt/IAdtCapabilities.ts:79` (`AdtUpdateOptionKey = 'source' | 'originalLanguage'`, documented as §5 "Where the option is declared" says)
- Modify: `packages/interfaces-adt/src/adt/IAdtTableSettings.ts:330` (`IAdtTableSettingsUpdatable<TMetadataUpdated, V, TRequiredOptions extends AdtUpdateOptionKey = never>`, its `updateMetadata` options intersected with `AdtRequiredUpdateOptions<TRequiredOptions>`)
- Create: a typecheck file beside the package's existing ones (`originalLanguageOption.typecheck.ts` or the package's naming)
- Modify: `CHANGELOG.md`, `package.json` (34.4.0)

**Interfaces:** Produces `AdtRequiredUpdateOptions<'originalLanguage'>` = `{ originalLanguage: string }`; `IAdtTableSettingsUpdatable<R, V, 'originalLanguage'>`.

- [ ] **Step 1:** Typecheck: an object typed `IAdtTableSettingsUpdatable<R, V>` accepts `updateMetadata` options without `originalLanguage`; with `'originalLanguage'` as third parameter, omitting it is a `@ts-expect-error`; `IAdtMetadataUpdatable<…, 'originalLanguage'>` the same.
- [ ] **Step 2:** `npm run check`. Expected: FAIL.
- [ ] **Step 3:** Implement the two type changes.
- [ ] **Step 4:** `npm run check`. Expected: PASS.
- [ ] **Step 5:** CHANGELOG `## [34.4.0] - <date>`: the new member, the new type parameter (default `never`, existing uses compile unchanged), and that code switching exhaustively over `AdtUpdateOptionKey` sees the new member. Version 34.4.0.
- [ ] **Step 6:** Commit `feat(interfaces-adt): originalLanguage update option (34.4.0)`.

### Gate A (controller, owner)

- [ ] Push once, open the PR (body ends with the attribution lines), Codex review, fix, full matrix if the repo has one, delete cancelled runs.
- [ ] **STOP:** owner approves the merge → `gh pr merge --merge` → verify MERGED and origin = merge commit → tags `interfaces-auth-sap-v4.1.0`, `interfaces-adt-v34.4.0` → owner publishes → verify both versions on the registry.

---

## Phase B — connection (this repo, branch `feat/http-language`, PR #114)

Depends on Gate A (`interfaces-auth-sap` `^4.1.0` from the registry).

### Task 3: The language option, its value rule and the header on every dressed request

**Files:**
- Modify: `package.json` (`@mcp-abap-adt/interfaces-auth-sap` `^4.1.0`), lockfile regenerated by `npm install`
- Modify: `src/connection/HttpTransport.ts` (options `language?: string`; constructor value rule; `protected languageHeaders(): Record<string, string>` beside `clientHeaders()` :755; in `dress()` :963 add it after the caller's headers unless the request carries its own `sap-language` in any letter case)
- Modify: `src/connection/createConnection.ts` (`httpAddress()` passes `spec.config.language` when stated)
- Create: `src/__tests__/httpLanguage.test.ts` (over `helpers/httpClientStub.ts`, each of on-prem, legacy, cloud)

**Interfaces:** Produces `HttpTransport` option `language?: string` and `languageHeaders()`; Tasks 4–6 extend the same test file.

- [ ] **Step 1: Failing tests** — with `language: 'RU'`: `sap-language: RU` on a stateless request, the CSRF fetch and its fallback after a `404`, the first request after `connect()`, the stateful-opening request and one inside the context, the cloud preflight, `resume()`'s request, a request resent after a CSRF renewal and after a 401 relogon. With none: no `sap-language` and no `accept-language` (any case) on all of them. Own header: `sap-language: DE` and `SAP-Language: DE` go out with `DE` once and no other spelling; `?sap-language=DE` in the URL and in `params`: URI unchanged and header `RU`. Constructor: `''`, `' RU'`, `'R\r\nX: y'`, `'E\n'` throw `TypeError` whose message does not contain the value; `'R'` accepted. `createConnection` with an HTTP config `language: 'RU'` sends the header.
- [ ] **Step 2:** `npm test -- src/__tests__/httpLanguage.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement as Files says. The "own header" check is a case-insensitive name comparison over the request's headers, plain code.
- [ ] **Step 4:** Same command. Expected: PASS. Then `npm test` whole. Expected: PASS.
- [ ] **Step 5:** Prove load-bearing: remove the `dress()` addition → stateless case red; remove the own-header check → `DE` case red; restore.
- [ ] **Step 6:** Commit `feat(connection): sap-language on every dressed HTTP request`.

### Task 4: The logoff carries the configured client and language

**Files:** Modify `src/connection/HttpTransport.ts` `sendLogoff()` (:1233, headers at :1265); test in `httpLanguage.test.ts`.

- [ ] **Step 1: Failing test** — on-prem ICF logoff, cloud logoff resource, cloud ICF fallback, with `client: '100'`, `language: 'RU'`, and a context whose extra headers carry `SAP-Client: 999` and `sap-language: DE` and `Authorization: x`: the logoff goes out with `sap-client: 100`, `sap-language: RU`, no authorization from the context, and the snapshotted `Cookie`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Build the headers in §2 "The logoff" order: affinity; context extra headers without `authorization`, `sap-client`, `sap-language` (any case); session headers; `clientHeaders()`, `languageHeaders()`; then `Accept`, request id, `sap-cancel-on-close`, `Cookie` from `logoffCookies()` taken before the first await.
- [ ] **Step 4:** Run the file, then `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(connection): the logoff's client and language win over the context's headers`.

### Task 5: No language in the `sap-usercontext` cookie

**Files:** Modify `src/connection/HttpTransport.ts` (`ingest()` :511 after its client overwrite :544-550; `dress()` cookie merge :996-1001); create a small module for the cookie edit if `HttpTransport.ts` would grow (e.g. `src/connection/userContextCookie.ts`, `withoutLanguage(cookieValue: string): string | undefined`, `undefined` = drop); test in `httpLanguage.test.ts`.

**Interfaces:** Produces `withoutLanguage(value: string): string | undefined` — pairs split on `&`, a pair's name the text before its first `=` decoded through `URLSearchParams`, trimmed, compared without case; every `sap-language` pair removed; others verbatim, in order; no pair left → `undefined`.

- [ ] **Step 1: Failing tests**, with and without `client: '100'`: after an answer setting `sap-usercontext=sap-language=RU&sap-client=100` the next `Cookie` holds no `sap-language` (with client `sap-usercontext=sap-client=100`; without, `sap-client=100` kept); a caller's `Cookie: sap-usercontext=sap-language=DE` goes out without it; a resumed session's cookies and `sessionCookies()` hold none; the cookie spelled `SAP-Usercontext`, a pair `SAP-Language=RU`, `sap%2Dlanguage=RU`, two `sap-language` pairs, a kept pair whose value holds `=`, and a cookie holding only `sap-language` (dropped). Test `a create's language does not leak into the next request without a client`: no client, no language; a request with own header `DE` answered with `Set-Cookie: sap-usercontext=sap-language=DE`; the next request carries no `sap-language` header and no language in its cookie.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement `withoutLanguage` and apply it in `ingest()` (every answer that set cookies, any configuration) and in `dress()` on the merged `Cookie`; `resume()` and `sessionCookies()` follow through the jar.
- [ ] **Step 4:** Run the file, then `npm test`. Expected: PASS. Prove load-bearing: skip it in `ingest()` → the no-client case red; restore.
- [ ] **Step 5:** Commit `fix(connection): no language survives in sap-usercontext`.

### Task 6: A reopened session, and the client on every request kind

**Files:** Test only, `httpLanguage.test.ts` (code changes only if a test shows a gap).

- [ ] **Step 1: Tests** — a session lost and reopened: the reopened CSRF fetch and stateful-opening request carry `sap-language: RU`; the same through `createConnection`'s `withCheckRelogon` rebuild. With `client: '100'` and `language: 'RU'`: the `sap-client` header and `sap-usercontext=sap-client=100` cookie on each request kind of Task 3 that `clientFromFirstRequest.test.ts` does not already cover (check it; add only what it lacks); a caller's `SAP-Client: 100` goes out once as `sap-client`; a request naming client `200` is still refused.
- [ ] **Step 2:** Run the file. Expected: PASS (if a case fails, it is a defect: fix in `HttpTransport.ts`, then PASS).
- [ ] **Step 3:** Commit `test(connection): reopened sessions and every request kind carry client and language`.

### Task 7: connection docs and version

**Files:** `README.md` (paragraph "The language is the wire's" beside "The client is the wire's", §2 Docs list), `docs/USAGE.md` (transport option `language`), `CHANGELOG.md` (`## [25.3.0] - <date>`: Added the option; Fixed the cookie leak and the logoff precedence), `package.json` 25.3.0. `docs/SCOPE.md` item 3: the implementer proposes "each request carries the configured language" in the report; the controller commits it.

- [ ] **Step 1:** Write the docs; `npm test` (runs `check:docs`). Expected: PASS.
- [ ] **Step 2:** Commit `docs(connection): the language is the wire's (25.3.0)`.

### Task 8: connection live test (controller runs it)

**Files:** Create `src/__tests__/httpLanguage-live.test.ts` per §9 "connection, live" (gated by `SAP_ENV_FILE`, `SAP_TEST_LANGUAGE`, `SAP_TEST_OTHER_LANGUAGE`, `SAP_TEST_USER_LANGUAGE`; skipped with its reason in the title).

- [ ] **Step 1 (implementer):** Write the three cases (stateless; stateful via `LOCK` of a disposable `$TMP` program it creates, asserting the read carried `sap-contextid`, the other-language read still answering in the context's; leftover cookie). The read: freestyle data preview `SELECT ddlanguage, @sy-mandt … FROM dd02t WHERE ddlanguage = @sy-langu` (one row). Logoff and delete in `finally`. Without the env it skips: `npm test`. Expected: PASS, skipped.
- [ ] **Step 2 (controller):** Ping E19, check the realm, add `SAP_TEST_LANGUAGE=RU`, `SAP_TEST_OTHER_LANGUAGE=EN`, `SAP_TEST_USER_LANGUAGE` (the test user's SU01 language) to the E19 env file, run the file once. Expected: PASS; the `$TMP` program deleted.
- [ ] **Step 3:** Commit `test(connection): live language on E19`.

### Gate B (controller, owner)

- [ ] Codex review of the branch, fixes, push once, full matrix, delete cancelled runs.
- [ ] Before the merge, the goal, spec and plan move to Phase D's branch (`mcp-abap-adt` `feat/http-language`, opened then as a draft PR) and leave this PR; the PR description lists what Phases C and D still owe.
- [ ] **STOP:** owner approves → merge → verify → tag `v25.3.0` → owner publishes → verify on the registry.

---

## Phase C — adt-clients and adt-strategies (repo `mcp-abap-adt-clients`, branch `feat/original-language`, one PR)

Depends on Gate A (`interfaces-adt` `^34.4.0`); independent of Phase B.

### Task 9: Reading the original language from a metadata document

**Files:**
- Create: `packages/adt-clients/src/utils/originalLanguage.ts` — `readOriginalLanguage(document: string): string` (throws on refusal), `checkOriginalLanguage(value: string): string` (step-4 rule)
- Modify: `packages/adt-clients/src/utils/requestHeaders.ts` — `originalLanguageHeaders(headers, ifMatch, charset, original: string)` and `metadataWriteHeaders(headers, ifMatch, charset, document: string)`, each returning `updateRequestHeaders(…)` plus `'sap-language'`
- Test: `packages/adt-clients/src/__tests__/unit/originalLanguage.test.ts`

**Interfaces:** Produces the two helpers above; refusal is an `Error` whose message is fixed and names `adtcore:masterLanguage` (no document text in it).

- [ ] **Step 1: Failing tests** — `sap-language` is `EN` for `<?xml version="1.0"?><x:obj xmlns:adtcore="http://www.sap.com/adt/core" adtcore:masterLanguage="EN"/>`; `If-Match` and charset handling equal `updateRequestHeaders`'s. Refused, nothing else returned: no attribute; `""`; `" EN"`; `" EN "`; `"E"`; `"ENG"`; a repeated attribute; the attribute under another prefix bound to the same namespace; a malformed document; `<a …EN…/><b/>`; a root followed by `text`. Review Focus tests: `accepts a declaration and comments before the root`; `ignores markup inside quotes, comments and CDATA` (an attribute value holding `>` and `</x:obj>`, a CDATA child holding `</x:obj>`, a trailing comment and PI — accepted); `sends a lowercase original as given` (`en` → `en`). `originalLanguageHeaders`: `'EN'` passes, `'E'`, `''`, `' EN'` refused.
- [ ] **Step 2:** `npm run test:unit -- src/__tests__/unit/originalLanguage.test.ts` in `packages/adt-clients`. Expected: FAIL.
- [ ] **Step 3:** Implement §5 steps 1–4: `XMLValidator.validate`; `XMLParser` with `preserveOrder: true`, `ignoreAttributes: false`, `trimValues: false`, `parseAttributeValue: false`; exactly one top-level element after skipping the declaration, PIs, comments and whitespace text; the plain-code after-root scan (track the root name and nesting, quoted attribute values, comments, CDATA, PIs; after the root's end only whitespace, comments, PIs); the attribute on the root with `xmlns:adtcore="http://www.sap.com/adt/core"` declared on the root; two ASCII letters. No regex.
- [ ] **Step 4:** Same command. Expected: PASS. Prove the after-root scan load-bearing (skip it → `root followed by text` red); restore.
- [ ] **Step 5:** Commit `feat(adt-clients): read a metadata write's original language`.

### Task 10: Every writer sends the language its row names

**Files:**
- Modify: every writer in the §5 writer table (`packages/adt-clients/src/core/…` file:line as listed): read-document rows → `metadataWriteHeaders(…, body)`; the four built rows → `originalLanguageHeaders(…, options.originalLanguage)`, with their class declaring `IAdtMetadataUpdatable<…, 'originalLanguage'>` (`AdtAuthorizationField`, `AdtFeatureToggle`, `AdtFunctionInclude`) and `IAdtTableSettingsUpdatable<…, V, 'originalLanguage'>` (`AdtTableSettings`); source, text-element and transport rows unchanged (`updateRequestHeaders`)
- Modify: `packages/adt-clients/package.json` (`@mcp-abap-adt/interfaces-adt` `^34.4.0`)
- Create: `packages/adt-clients/src/__tests__/unit/writerLanguages.test.ts` (one table test, one row per writer-table row, over a recording connection)
- Create: `packages/adt-clients/src/__tests__/typechecks/originalLanguageOption.ts` (§9 compile-only cases)

- [ ] **Step 1: Failing tests** — per row: a metadata writer given a document with `adtcore:masterLanguage="DE"` under a system context whose `masterLanguage` is `EN` sends `sap-language: DE`; a built writer given `originalLanguage: 'DE'` sends `DE`; every source writer (structure, append structure, table source included), the text-element write and the transport write send no `sap-language`. A read-document writer given a document without the attribute rejects and records no request. Typecheck: the four `updateMetadata` without `originalLanguage` are `@ts-expect-error`; with it they compile; feature toggle's and function include's source `update` and domain's `updateMetadata` compile without it.
- [ ] **Step 2:** Run the test file and `npm run test:check`. Expected: FAIL.
- [ ] **Step 3:** Wire each writer as Files says; the message-class message writer passes the rebuilt document.
- [ ] **Step 4:** Same commands, then `npm test` in `packages/adt-clients` (unit entry; no live). Expected: PASS.
- [ ] **Step 5:** Commit `feat(adt-clients)!: metadata writes go in the object's original language`.

### Task 11: Batch envelopes carry the language

**Files:** Modify `packages/adt-clients/src/batch/AdtBatchConnection.ts` (`Pending.language: string | undefined`; `makeAdtRequest` records and removes the part's own `sap-language`, any case; envelope key = (session key, language); the envelope request carries `sap-language` when its run has one; remove the 100-envelope bound :80-82; refuse an envelope that would take no part before sending, `Error` in fixed words); test `packages/adt-clients/src/__tests__/unit/batch/batchLanguages.test.ts`.

- [ ] **Step 1: Failing tests** (§9 batch unit): part header `sap-language`/`SAP-Language` moved to the envelope; `[none, EN, EN, RU, none]` stateless → four envelopes in order, each part answered from its own; `LOCK`(none) → `PUT`(EN) → `UNLOCK`(none) → three envelopes in order; a languageless envelope carries no `sap-language`; 150 writes alternating two originals → 150 envelopes in queue order, each part resolved; an envelope taking no part (key function forced through a test seam) refused before anything is sent; Review Focus `debugger batch without languages stays one envelope`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the file and the existing `batchConnection.test.ts`, `batchFinalisation.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(adt-clients)!: a batch splits at each change of language, no envelope bound`.

### Task 12: adt-strategies 0.31.0 — the table-settings reading's original language

**Files:** Modify `packages/adt-strategies/src/results/tableSettings.ts` (reading gains `originalLanguage?: string` from the root's `adtcore:masterLanguage`, step-4 rule; absent when missing or invalid); tests beside the package's readings tests; `package.json` 0.31.0 (`interfaces-adt` `^34.4.0`), `CHANGELOG.md`.

- [ ] **Step 1: Failing test** — a settings document with `EN` → `originalLanguage: 'EN'`; without → absent; with `"E"` → absent.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(adt-strategies): table settings reading carries the original language (0.31.0)`.

### Task 13: Which kinds' documents carry the original language (controller, live, read only)

- [ ] **Step 1:** Script at the adt-clients level (scratchpad), one logon per run, logoff in `finally`: read the metadata of one existing object of every read-document kind of the §5 table, and of table technical settings, on E19 and on the trial (ABAP Cloud); record per kind and platform whether the root carries a valid `adtcore:masterLanguage`.
- [ ] **Step 2:** Hand the result to Task 14; a kind without it is listed as not writable; if table settings lack it on a platform, Task 16's fallback is the path there.

### Task 14: adt-clients docs and versions

**Files:** `packages/adt-clients/README.md` (the §5 rule table, the metadata-write contract, the kinds not writable from Task 13), `packages/adt-clients/docs/usage/MIGRATION-50.0.md` (§5 Docs text), `CHANGELOG.md` (`## [50.0.0] - <date>`), `package.json` 50.0.0.

- [ ] **Step 1:** Write; run the package's docs checks (`npm test` covers `docsImportsResolve`). Expected: PASS.
- [ ] **Step 2:** Commit `docs(adt-clients): original-language writes and migration to 50.0`.

### Gate C (controller, owner)

- [ ] Codex review, fixes, push once, CI, delete cancelled runs.
- [ ] **STOP:** owner approves → merge → verify → tags `adt-strategies-v0.31.0`, `adt-clients-v50.0.0` → owner publishes → verify.

---

## Phase D — mcp-abap-adt (repo `mcp-abap-adt`, branch `feat/http-language`, one PR)

Depends on Gates A, B, C.

### Task 15: The destination's language reaches the HTTP wire

**Files:** `package.json` of each package that depends on them (`connection` `^25.3.0`, `adt-clients` `^50.0.0`, `adt-strategies` `^0.31.0`, `interfaces-adt` `^34.4.0`, `interfaces-auth-sap` `^4.1.0`); `server-runtime/src/stdio/auth/brokerFactory.ts` (`httpSettingsOf(authType, url, client, language)` :159, call at :378 passes `keys.language`); `server-runtime/src/stdio/launcher.ts` `displayAddressOf` (:706) shows `Language` for HTTP; test `server-runtime/src/stdio/__tests__/auth/brokerFactory.test.ts`.

- [ ] **Step 1: Failing tests** — an HTTP destination with `SAP_LANGUAGE` from each source (CLI, process env, `.env`, service key, YAML) has that `language`, by rank; none → no `language` key; an `x-sap-url` connection's settings carry none while its `x-sap-language` reaches a create's header; the startup summary shows `Language` for an HTTP destination stating one.
- [ ] **Step 2–4:** Run the file (FAIL), implement, run (PASS); `npm run build` and `npm run test:check`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: an HTTP destination's language goes on every request`.

### Task 16: Table settings written in the table's original language

**Files:** `src/handlers/table/high/handleUpdateTableSettings.ts` (`Patched` :275 gains `originalLanguage: string`; `patchStep` :286 passes it as the option; `patchOnPrem` :315, `patchCloud` :357 and `patchTableSettingsUnderLock` take it from the reading, else a stateless `getTable().readMetadata` under the held lock before the `PUT`, else refuse step `patch` "the object's original language could not be read; nothing was written"); `src/lib/adtClientContract.ts` `TableSettingsApi` (third parameter `'originalLanguage'`); tests `src/__tests__/unit/tableSettings/updateTableSettings.test.ts`.

- [ ] **Step 1: Failing tests** (§9 server unit), on both variants and through `patchTableSettingsUnderLock`: the `PUT`'s `originalLanguage` is the reading's; reading without it → the table's metadata read (stateless, after the lock, before the `PUT`) and its language used, on the lock-owning and the already-locked path; neither → step `patch` refuses, no `PUT`.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat: table settings carry the table's original language`.

### Task 17: Server docs, help and version

**Files:** per §7 Docs (`server-runtime/src/stdio/launcher.ts` help, `coreParameters.ts` `DESTINATION_KEY_HELP.language`, `docs/user-guide/CLI_OPTIONS.md`, `CLIENT_CONFIGURATION.md`, `AUTHENTICATION.md`, `README.md`, `docs/installation/*`, `tests/test-config.yaml.template` with the `http_language` section), the `x-sap-language` lines (`server-runtime/src/http/launcher.ts:81`, `server-runtime/src/sse/launcher.ts:84`) per §5 Docs, `CHANGELOG.md` `## [26.6.0] - <date>` with the §7 notes, versions 26.6.0 across the repo's packages and registry metadata as its release tooling does it.

- [ ] **Step 1:** Search every affected repo for "RFC only", `masterLanguage`, `SAP_LANGUAGE`, `x-sap-language` descriptions; fix each stale one.
- [ ] **Step 2:** `npm run build`, `npm run test:check`, `npm run release:dry`. Expected: PASS, 19 packages.
- [ ] **Step 3:** Commit `docs: the logon language on HTTP (26.6.0)`.

### Task 18: Server live tests (controller runs them)

**Files:** a live test under `src/__tests__/integration/coverage/` per §9 "server, live", gated by test-config `http_language` (`language`, `original_language`).

- [ ] **Step 1 (implementer):** Write the read case and the write case (class created with `master_language` = `original_language`; description updated through lock, metadata write, unlock; the wire log shows the `PUT` with `sap-language: <original_language>` and neither the session-type header nor `sap-contextid`; `SEOCLASSTX` via `GetSqlQuery`: the original row holds the new text, no `language` row) and the batch case; the class deleted in `finally`. Without the section it skips.
- [ ] **Step 2 (controller):** Set `http_language: { language: RU, original_language: EN }` in the E19 test config; run the file on the HTTP destination, then on the RFC destination. Expected: PASS both; no leftover objects.
- [ ] **Step 3:** Commit `test: live language on HTTP and RFC`.

### Gate D (controller, owner)

- [ ] Codex review, fixes, push once, `npm run pr:matrix -- <PR>`, delete cancelled runs.
- [ ] **STOP:** owner approves → merge → verify → tag `v26.6.0` → bring the main checkout to the tag (ff-only pull, install, build, `git describe --exact-match`) → owner publishes → `npm run release:verify`.
- [ ] Before that merge, delete the goal, spec and plan from the branch; this closes the task.
