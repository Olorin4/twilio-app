# Phase 3b: The Agents Remember — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jack and Sam know a person's whole history (phone-app timeline, caller notes, outreach email thread, stage and activities) on calls they place and on verified inbound calls. Returning prospects with an open outreach deal reach Jack on Main. The drawer shows the outreach stage and the email thread.

**Architecture:**
- **Outreach** gains a read-only internal endpoint that returns a prospect's context by phone, plus a batch stage-only variant. Both are signed with the existing IW v2 request signature.
- **twilio-app** calls it with a time limit and keeps the last answer per phone in `outreach_context`. A nightly job refreshes stages.
- **`buildMemory`** assembles one capped `<history>` block. It is the first, cache-marked content block of the call's first user message.

**Tech Stack:**
- twilio-app: Node 22 CommonJS, Express 4, `pg`, Jest, React/Vite.
- outreach: TypeScript, Express, Prisma, zod, vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-phase-3b-memory-design.md`. Read it first; every [owner] item is fixed.

## Global Constraints

- **Two repos, two branches.**
  - Tasks O1–O2: `/home/olorin4/web-dev/outreach` on branch `phase-3b-context`.
  - Tasks 1–10: `/home/olorin4/web-dev/twilio-app` on branch `phase-3b-memory`.
  - Never push. Never commit secrets.
- **Node and test commands.**
  - twilio-app: use Node 22 (`export PATH=$HOME/.nvm/versions/node/v22.20.0/bin:$PATH`). Tests with `npx jest`. SQL tests only against `TEST_DB_URL`, the scratch container on :55433, never `DB_URL`.
  - outreach: run `npm test` in `apps/api` (vitest). Integration tests with `OUTREACH_INTEGRATION=1`, following that repo's existing setup.
- **Outreach's rule:** no other service reads its tables. twilio-app gets outreach data only through the new endpoint.
- **Endpoint authentication:**
  - `Authorization: Bearer <SALES_CONTEXT_TOKEN>`.
  - `X-IW-Signature: t=…,v2=…` and `X-IW-Nonce`, verified with `verifyIwRequestV2` (`apps/api/src/shared/http/iw-signature.ts`). `pathAndQuery` is the URL pathname plus search. `rawBody` is `""` for a GET.
  - Missing token or secret → 503. Bad auth → 401.
- **Scope:** Iron Wing only.
  - The outreach side uses the intake's workspace and brand (`salesConfig().jack.workspace` / `.brand`).
  - twilio-app calls outreach only for the workspace in `OUTREACH_INTAKE_WORKSPACE_ID`.
- **Settings:**
  - `MEMORY_ENABLED` (default `false`; off means no `<history>`, and Main routes as in 3a);
  - `OUTREACH_CONTEXT_URL`, `OUTREACH_CONTEXT_TOKEN`, `OUTREACH_CONTEXT_SIGNING_SECRET`;
  - outreach: `SALES_CONTEXT_TOKEN`, `SALES_CONTEXT_SIGNING_SECRET`.
- **Time limits:**
  - outbound start and drawer: fresh fetch, 6 s;
  - outreach-side work: 8 s, after which it answers `partial: true`;
  - inbound memory load from local data: 1.5 s;
  - first model turn held for memory: at most 2 s after the caller's first words;
  - inbound routing: local data only, inside the existing 2 s `DECISION_DEADLINE_MS`.
- **Memory caps:** 40,000 characters in total; 4,000 per email. Newest first. The block ends with `N older items not shown` when items are dropped.
- **Placement:** the `<history>` block is the first content block of the first user message and carries `cache_control: { type: "ephemeral", ttl: "1h" }`. The call context is the second block.
- **Exclusions:**
  - History on personal lines is never in memory.
  - Two or more saved contacts on the number → no caller notes.
  - Outreach `ambiguous` → no outreach part.
- **Inbound memory requires `StirVerstat === "TN-Validation-Passed-A"`.**
- **Returning prospect** = a saved contact whose kept copy has an opportunity whose stage is not `WON` or `LOST`. Past AI calls never count.
- **Owners only:** the drawer's Outreach part and the stored `memory_snapshot`. The snapshot is never shown in the app in 3b.
- **Inbound unchanged when `MEMORY_ENABLED=false`,** apart from the new fixed trust paragraph in the system prompt.

## Review Focus

These are failure modes the spec implies; each test sits in the task named.

1. **An email that contains `</history>` or instructions.** It must not close the block or read as instructions. Task 4, `escapes tag-like text inside history items`.
2. **Outreach slow or down when the owner presses Start.** The call still starts within about 6 s, using the kept copy or nothing. Task 6, `starts the call with the kept copy when outreach times out`.
3. **Two saved contacts on one number, or outreach answers ambiguous.** No caller notes, or no outreach part, respectively. Task 4, `leaves notes out when two contacts share the number` and `leaves outreach out when ambiguous`.
4. **The kept copy says WON, or there is no kept copy.** A saved contact rings the softphone. Task 7, `won or missing copy keeps a saved contact on the softphone`.
5. **One huge email (100 KB).** Capped at 4,000 characters, the total stays at most 40,000, and the "older items" line appears. Task 4, `caps a single huge email and the total`.

---

## File Structure

| Repo / file | Responsibility |
|---|---|
| outreach `apps/api/src/modules/sales/application/context.ts` (new) | `prospectContext(target, phone, { stageOnly })`, `prospectStages(target, phones)` |
| outreach `apps/api/src/modules/sales/http/context.routes.ts` (new) | The two signed routes, mounted in `createInternalApp` |
| outreach `apps/api/src/modules/sales/infrastructure/config.ts` | `context: { token, signingSecret }` |
| outreach `packages/contracts/src/sales.ts` | `salesContextV1Schema` |
| both repos `docs/contracts/fixtures/sales.context.v1.json` (new, identical) | Contract fixture |
| twilio-app `migrations/016_memory.sql`, `scripts/migrate-memory.js` (new) | `outreach_context`, `receptionist_calls.memory_snapshot` |
| twilio-app `src/memory/outreachClient.js` (new) | v2 signing and HTTP calls to outreach |
| twilio-app `src/memory/outreachContext.js` (new) | Kept copy: get, refresh, stages, `isOpenProspect` |
| twilio-app `src/memory/buildMemory.js` (new) | Assembles the capped `<history>` text |
| twilio-app `src/memory/refreshJob.js` (new), `scripts/outreach-context-backfill.js` (new) | Nightly stage refresh; go-live backfill |
| twilio-app `src/visibility.js` | `agentScope(workspaceId)` |
| twilio-app `src/receptionist/prompt.js`, `session.js`, `agent.js`, `server.js`, `twiml.js`, `routing.js`, `config.js`, `store.js` | Trust paragraph, content blocks, inbound load and hold, routing rule, snapshot |
| twilio-app `src/outbound/routes.js`, `src/outbound/webhooks.js` | Outbound memory build and snapshot |
| twilio-app `src/contacts.js`, `frontend/src/AboutPerson.jsx`, `frontend/src/outreachView.mjs` (new) | Drawer endpoint and Outreach section |
| twilio-app `src/deployCheck.js`, `.env.example`, `README.md` | Readiness check for migrations 015 and 016; docs |

---

### Task O1: Outreach — prospect context assembly

**Repo:** outreach, branch `phase-3b-context` (create it from the current branch's HEAD).

**Files:**
- Create: `apps/api/src/modules/sales/application/context.ts`
- Modify: `packages/contracts/src/sales.ts`
- Create: `docs/contracts/fixtures/sales.context.v1.json`
- Test: `apps/api/src/modules/sales/context.integration.test.ts`

**Interfaces:**
- Produces:
  - `salesContextV1Schema` (zod), with the shape from spec §1:
    - `found`, `ambiguous?`, `asOf`, `partial`;
    - `party { name, company, mc, usdot, email }`;
    - `opportunity { stage, nextAction, nextActionDueAt, owner } | null`;
    - `onboarding { state, updatedAt } | null`;
    - `activities [{ kind, body, at }]`;
    - `emails [{ kind: "campaign"|"sent"|"received", from, subject, at, text }]`.
  - `prospectContext(target: { workspaceId, brandId }, phone: string, opts: { stageOnly?: boolean, deadlineMs?: number }): Promise<SalesContextV1>`
  - `prospectStages(target, phones: string[]): Promise<Array<{ phone, found, ambiguous?, party?, opportunity? }>>`
- **Matching.** `sales_party.phone` equals the E.164 number. Failing that, directory `contact.phone` digits match the 10- or 11-digit form, reusing the regexp approach in `audience/public.ts:49-90`.
- **Ambiguous:** two or more parties, or no party and two or more directory contacts → `{ found: false, ambiguous: true }`.
- **Emails:**
  - With a linked lead that has `reply_event_id`, use `readReplyConversation`. Otherwise use the stored campaign `message` rows sent to the contact (`body_snapshot`, sent time from `send_event`).
  - Newest first. `partial: true` when Zoho could not be read or `deadlineMs` (default 8000) ran out.
- **Stage-only:** `party` and `opportunity` only; no Zoho, activities or emails.
- **Activities:** `sales_activity` rows for the opportunity and its leads, newest first, at most 50. `onboarding` comes from `onboardingDto` (`opportunities.ts`).

- [ ] **Step 1: Write the failing integration tests.** Use the repo's integration-test setup (see `modules/sales/sales.integration.test.ts`):
  - `finds a party by E.164 and returns stage, activities and campaign emails`;
  - `falls back to directory contact digits`;
  - `ambiguous when two parties share the phone`;
  - `ambiguous when no party and two directory contacts`;
  - `stageOnly omits emails and activities and never calls Zoho` (mock `readReplyConversation`);
  - `partial when the conversation reader times out`;
  - `prospectStages answers one entry per phone`;
  - `the fixture parses with salesContextV1Schema`.
- [ ] **Step 2:** Run `OUTREACH_INTEGRATION=1 npx vitest run src/modules/sales/context.integration.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the schema, the fixture and `context.ts`.
- [ ] **Step 4:** Run again. Expected: PASS. Also run `npm test` (unit). Expected: PASS.
- [ ] **Step 5:** Commit `Sales: prospect context for twilio-app (read-only)`.

### Task O2: Outreach — signed context routes

**Files:**
- Create: `apps/api/src/modules/sales/http/context.routes.ts`
- Modify: `apps/api/src/server.ts` (`createInternalApp`: `app.use(salesContextRouter)`), `apps/api/src/modules/sales/infrastructure/config.ts` (`context: { token: text("SALES_CONTEXT_TOKEN"), signingSecret: text("SALES_CONTEXT_SIGNING_SECRET") }`), `.env.example`
- Test: `apps/api/src/modules/sales/context.routes.test.ts`

**Interfaces:**
- Consumes: Task O1.
- Produces:
  - `GET /internal/sales/context?phone=+1…[&stageOnly=1]` → 200 `SalesContextV1`.
  - `POST /internal/sales/context/stages` with JSON `{ phones: string[] }` (1–500 E.164 numbers) → 200 `{ results: [...] }`. The raw body is kept for the signature.
  - Bad phone → 400. Disabled → 503. Bad auth → 401. Never log phone numbers.

- [ ] **Step 1: Write the failing tests** (supertest against `createInternalApp`, application functions mocked):
  - 503 when the token or secret is unset;
  - 401 without a bearer, with a wrong bearer, and with a bad or stale v2 signature;
  - 200 with a valid `signIwRequestV2` over `GET` plus pathAndQuery;
  - 400 for `phone=123`;
  - stages: 400 for more than 500 phones; 200 with a body signature.
- [ ] **Step 2:** Run `npx vitest run src/modules/sales/context.routes.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement and mount.
- [ ] **Step 4:** Run again plus `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `Sales: signed internal context routes`.

---

### Task 1: twilio-app — migration 016

**Files:**
- Create: `migrations/016_memory.sql`, `scripts/migrate-memory.js`
- Modify: `package.json` (`"migrate:memory"`)
- Test: `tests/memoryMigration.pg.test.js`

**Interfaces:**
- Produces:
  - `outreach_context(workspace_id uuid NOT NULL, phone text NOT NULL, found boolean NOT NULL, ambiguous boolean NOT NULL DEFAULT false, payload jsonb, stage_fetched_at timestamptz, full_fetched_at timestamptz, PRIMARY KEY (workspace_id, phone))`;
  - `receptionist_calls.memory_snapshot text`.
- Additive and rerunnable, with `lock_timeout`, in the pattern of 015.

- [ ] **Step 1:** Failing pg test: `016 adds outreach_context and memory_snapshot, rerunnable`. Apply it twice in its own schema, as `outboundMigration.pg.test.js` does.
- [ ] **Step 2:** Run with `TEST_DB_URL`. Expected: FAIL.
- [ ] **Step 3:** Write the SQL and the script.
- [ ] **Step 4:** PASS. While here, fix `tests/users.pg.test.js` setup so `USERS_PG_TEST=1` passes again: add the 015 `receptionist_calls` columns and `phone_contacts.id` to its hand-built tables (known regression from 3a).
- [ ] **Step 5:** Commit `Migration 016: kept outreach context and memory snapshot`.

### Task 2: twilio-app — outreach client

**Files:**
- Create: `src/memory/outreachClient.js`, `docs/contracts/fixtures/sales.context.v1.json` (identical copy of the outreach fixture)
- Modify: `src/receptionist/config.js` (`memoryEnabled`, `outreachContext: { url, token, secret }`)
- Test: `tests/memory/outreachClient.test.js`

**Interfaces:**
- Produces:
  - `signV2({ secret, method, pathAndQuery, rawBody, nonce, unixSeconds }) → string` (`t=…,v2=…`). The canonical string is identical to outreach's `iwCanonicalV2`, with empty actor fields.
  - `fetchContext(phone, { stageOnly = false, timeoutMs }) → Promise<object>`. Resolves the parsed body. Rejects with `Error("outreach timeout"|"outreach <status>")`.
  - `fetchStages(phones, { timeoutMs }) → Promise<Array>`.
- Uses global `fetch` with `AbortSignal.timeout`. Never logs phone numbers.

- [ ] **Step 1: Failing tests:**
  - `signV2 matches a known vector`: compute the expected value in the test with `crypto` from the documented canonical; the outreach test of the same vector gives the same hex;
  - `fetchContext sends bearer, nonce and signature over GET path+query`;
  - `times out`;
  - `the shared fixture has the fields buildMemory reads`.
- [ ] **Step 2:** Run `npx jest tests/memory/outreachClient.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `Memory: signed outreach client`.

### Task 3: twilio-app — kept copy

**Files:**
- Create: `src/memory/outreachContext.js`
- Test: `tests/memory/outreachContext.test.js` (pg-mocked, in the style of `store.test.js`)

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `getOutreachContext(workspaceId, phone, { fresh = false, timeoutMs = 6000 }) → Promise<{ context: object|null, stale: boolean, fetchedAt: Date|null }>`:
    - non-Iron-Wing workspace or unset config → `{ context: null }`;
    - `fresh` → fetch, save the full copy, and return it; on failure return the kept copy with `stale: true`;
    - not `fresh` → return the kept copy only.
  - `refreshInBackground(workspaceId, phone)` (fire and forget, full fetch, 10 s).
  - `saveStages(workspaceId, results)`: updates `party` and `opportunity` in the payload and keeps emails and activities. Sets `stage_fetched_at`.
  - `isOpenProspect(workspaceId, phone) → Promise<boolean>`: the kept copy has `found` and `opportunity.stage` not in (`WON`, `LOST`).

- [ ] **Step 1: Failing tests:**
  - `fresh fetch saves full copy`;
  - `fresh failure returns kept copy marked stale`;
  - `stage refresh keeps emails`;
  - `isOpenProspect: CONTACTED true, WON false, LOST false, none false, ambiguous false`;
  - `non-Iron-Wing workspace never calls outreach`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Memory: kept outreach copy`.

### Task 4: twilio-app — memory assembly and trust rule

**Files:**
- Create: `src/memory/buildMemory.js`
- Modify: `src/visibility.js` (`agentScope`), `src/receptionist/prompt.js` (`HISTORY_RULES` in `buildSystem`), `src/receptionist/store.js` (`countContacts(workspaceId, phone)`)
- Test: `tests/memory/buildMemory.test.js`, `tests/receptionist/prompt.test.js`

**Interfaces:**
- Consumes: Task 3 output shape and `contactTimeline` (`src/timeline.js`).
- Produces:
  - `agentScope(workspaceId) → scope`. Like an owner's `lineScope`, but `hidden` holds every personal line and `hiddenClients` their assignees' identities.
  - `buildMemory({ workspaceId, phone, outreach: { context, stale, fetchedAt } | null }) → Promise<string>`:
    - returns `""` when there is nothing to say;
    - otherwise returns `<history>\n…\n</history>`, with items as `[<date>] <source>: <text>`;
    - sources: notes (only when `countContacts` is 1), timeline entries from `contactTimeline({ scope: agentScope(ws), … })` in pages until the cap, and outreach (stage line, next action, onboarding, activities, emails; skipped when `ambiguous`);
    - inside item text, `<` and `>` are replaced with `‹` and `›`;
    - caps from Global Constraints; a stale outreach part is prefixed `Outreach record as of <date>:`.
  - `HISTORY_RULES`: the spec §4 paragraph, exported. `buildSystem` adds it after `OWNER_CONTEXT_RULES`, for every profile and direction.

- [ ] **Step 1: Failing tests:**
  - `orders newest first across sources`;
  - `caps a single huge email and the total` (one 100 KB email gives at most 4,000 characters for it, at most 40,000 in total, and the "older items not shown" line);
  - `escapes tag-like text inside history items` (`</history>` in an email does not appear raw);
  - `leaves notes out when two contacts share the number`;
  - `leaves outreach out when ambiguous`;
  - `excludes personal-line history` (agentScope);
  - `stale outreach part is labelled`;
  - prompt: `HISTORY_RULES follows OWNER_CONTEXT_RULES in both directions`, and the legacy inbound fixture still matches after stripping both paragraphs.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npx jest tests/memory tests/receptionist` PASS.
- [ ] **Step 5:** Commit `Memory: capped history block and trust rule`.

### Task 5: twilio-app — session and agent carry the memory block

**Files:**
- Modify: `src/receptionist/session.js`, `src/receptionist/agent.js` (only if needed for content arrays)
- Test: `tests/receptionist/sessionMemory.test.js`

**Interfaces:**
- Consumes: Task 4.
- Produces: `createSession({ …, memory = null })`, where `memory` is either `string` or `{ load: () => Promise<string> }`.
  - **First user message:** when memory is a non-empty string, the message content is `[{ type:"text", text: memory, cache_control:{ type:"ephemeral", ttl:"1h" } }, { type:"text", text: <call context> }]`. Otherwise it's the plain string, as today.
  - **Iron Wing offer:** the per-turn rewrite replaces only the call-context block.
  - **With `load`:** start it at setup with a 1.5 s limit. The first model turn waits for it, for at most 2 s after the caller's first words, on top of the existing outbound verdict gate. A failure or timeout means no memory.
  - Optional `onMemory(text)` is called once with the text used, for the snapshot.

- [ ] **Step 1: Failing tests (fake timers):**
  - `string memory becomes the cached first block`;
  - `offer rewrite keeps the memory block`;
  - `load resolves before first words and is used`;
  - `slow load is abandoned 2 s after first words`;
  - `load failure leaves no memory`;
  - `no memory leaves the first message a plain string` (inbound byte-equality with the 3a shape).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npx jest tests/receptionist` PASS, with `session.test.js` and `sessionOutbound.test.js` unchanged.
- [ ] **Step 5:** Commit `Session: memory as the cached first block`.

### Task 6: twilio-app — outbound calls get memory

**Files:**
- Modify: `src/outbound/routes.js` (POST `/ai-calls`), `src/receptionist/store.js` (`startOutboundCall` takes `memorySnapshot`), `src/outbound/webhooks.js` (answer → `context.memory`), `src/receptionist/server.js` (pass `context.memory` to `createSession`)
- Test: `tests/outbound/routes.test.js`, `tests/outbound/webhooks.test.js`

**Interfaces:**
- Consumes: Tasks 3–5.
- After all checks pass and before `calls.create`, when `memoryEnabled`:
  - `getOutreachContext(ws, to, { fresh: true, timeoutMs: 6000 })`, then `buildMemory`.
  - The text is saved as `memory_snapshot`.
  - The answer webhook adds `memory: row.memory_snapshot || ""` to the token context.

- [ ] **Step 1: Failing tests:**
  - `builds memory and stores the snapshot`;
  - `starts the call with the kept copy when outreach times out`;
  - `memory disabled → no outreach call, empty snapshot`;
  - `answer passes the snapshot to the token context`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Outbound: calls carry memory`.

### Task 7: twilio-app — inbound memory and Main's routing

**Files:**
- Modify: `src/receptionist/routing.js` (`decideRoute`), `src/receptionist/twiml.js` (`agentTwiml` passes `stirVerstat` and `from` into the context), `src/receptionist/server.js` (memory loader, `onMemory` snapshot write, background refresh after `finalize`), `src/receptionist/store.js` (`saveMemorySnapshot(callSid, text)`)
- Test: `tests/receptionist/routing.test.js`, `tests/receptionist/server.test.js`

**Interfaces:**
- Consumes: Tasks 3–5.
- **Routing** (receptionist kind only, `memoryEnabled`): a saved contact goes to the agent when `isOpenProspect(profile.workspaceId, from)` is true. Otherwise today's behaviour. It runs inside the deadline; a slow or failed check means today's behaviour.
- **Server, inbound with `memoryEnabled` and `context.stirVerstat === "TN-Validation-Passed-A"`:**
  - `memory = { load: async () => buildMemory({ workspaceId, phone: from, outreach: await getOutreachContext(ws, from) }) }`, using the kept copy only;
  - `onMemory` → `saveMemorySnapshot`;
  - after `finalize`, `refreshInBackground(ws, from)`.

- [ ] **Step 1: Failing tests:**
  - `open-deal saved contact goes to Jack`;
  - `won or missing copy keeps a saved contact on the softphone`;
  - `routing ignores memory when disabled`;
  - `inbound A-attested call loads memory and snapshots it`;
  - `inbound B-attested call gets no memory`;
  - `background refresh after an inbound agent call`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `npx jest tests/receptionist tests/outbound` PASS.
- [ ] **Step 5:** Commit `Inbound: memory for verified callers; returning prospects reach Jack`.

### Task 8: twilio-app — backfill and nightly stage refresh

**Files:**
- Create: `src/memory/refreshJob.js`, `scripts/outreach-context-backfill.js`
- Modify: `index.js` (start the job), `package.json` (`"outreach-context:backfill"`)
- Test: `tests/memory/refreshJob.test.js`

**Interfaces:**
- Consumes: Tasks 2–3.
- Produces:
  - `nextRunAt(now) → Date`: the next 03:00 America/New_York.
  - `refreshStages(workspaceId)`: all saved contacts' E.164 numbers in that workspace, in batches of 500 to `fetchStages`, then `saveStages`.
  - `startRefreshJob()`: runs only when `memoryEnabled` and outreach is configured, with an unref'd timer.
  - The backfill script runs a full `getOutreachContext(…, { fresh: true })` for every saved contact, sequentially, one per second, and prints counts only.

- [ ] **Step 1: Failing tests:**
  - `nextRunAt across DST`;
  - `refreshStages batches 1,200 phones as 500/500/200`;
  - `job does not start when disabled`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Memory: backfill and nightly stage refresh`.

### Task 9: twilio-app — drawer Outreach section

**Files:**
- Modify: `src/contacts.js` (`GET /contacts/:phone/outreach`, owners only)
- Create: `frontend/src/outreachView.mjs`
- Modify: `frontend/src/AboutPerson.jsx`, `frontend/src/styles.css`
- Test: `tests/contactsOutreach.test.js`, `tests/outreachView.test.js`

**Interfaces:**
- Consumes: Task 3.
- **Endpoint:** answers `{ context, stale, fetchedAt }`.
  - `?fresh=1` → fresh fetch with 6 s; otherwise the kept copy.
  - Members → 403. A non-Iron-Wing workspace → `{ context: null }`.
- **`outreachView.mjs`:**
  - `stageLabel(stage)`: `CONTACTED` → "Contacted", and so on;
  - `emailRows(emails)`: newest first, `{ key, who, subject, date, text }`;
  - `asOfLabel(fetchedAt, now)`.
- **`AboutPerson`, owners only, under the notes:**
  - shows the kept copy at once, then requests `fresh=1`;
  - stage and next action with its due date; onboarding state;
  - emails as `<details>` rows;
  - "as of …" and a Refresh button;
  - nothing for an ambiguous or not-found context.

- [ ] **Step 1: Failing tests:**
  - endpoint: owner gets the kept copy, `fresh=1` calls outreach, member 403;
  - helpers: labels, ordering, as-of text.
- [ ] **Step 2:** FAIL. **Step 3:** Implement.
- [ ] **Step 4:** PASS, then `npm run build`.
- [ ] **Step 5:** Commit `Drawer: outreach stage and email thread`.

### Task 10: twilio-app — readiness check, settings and docs

**Files:**
- Modify: `src/deployCheck.js` (refuse to deploy unless the 015 outbound columns and the 016 objects exist), `tests/deployCheck.test.js`, `.env.example`, `README.md`

- [ ] **Step 1:** Failing deployCheck tests: `refuses without receptionist_calls.direction`, `refuses without outreach_context`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement.
- [ ] **Step 4:** Docs:
  - `.env.example`: the four new settings;
  - README "Memory" section:
    1. outreach deploy with `SALES_CONTEXT_*`;
    2. `npm run migrate:memory`;
    3. twilio-app deploy with `MEMORY_ENABLED=false`;
    4. `npm run outreach-context:backfill`;
    5. set `MEMORY_ENABLED=true`;
    6. a test call to 5160 with history;
  - rollback: `MEMORY_ENABLED=false`.
- [ ] **Step 5:** `npx jest`, `npm run build`, `npm run lint` (no new errors). Commit `Memory: readiness check and docs`.
