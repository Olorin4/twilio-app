# Phase 3d: Sam, the AI Dispatcher — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dispatcher agent (Sam) talks freely about loads with the person he calls, and with verified callers whose contact is marked Driver or Broker. An urgent call he places emails the owner.

**Architecture:**
- **Contact type:** a nullable `phone_contacts.contact_type` column, edited in Contacts and in the drawer.
- **Inbound:** the webhook reads the type next to the caller notes, and only for a verified caller with exactly one matching contact. It is carried in the call token.
- **Open or closed:** one pure function, `openDispatch`, decides per call. `buildSystem` then swaps the fraud paragraph for a dispatch paragraph.
- **Email:** finalize's email step lets an outbound `urgent` call through, and the alert email gains the brief and its answers.

**Tech Stack:** Node 22 (CommonJS), Express, PostgreSQL (`pg`), Jest, React (Vite), Twilio ConversationRelay, Anthropic SDK.

**Spec:** `docs/superpowers/specs/2026-12-01-phase-3d-sam-dispatcher-design.md`

## Global Constraints

- **Contact type values:** exactly `driver` and `broker`. Absent means NULL. The column is `phone_contacts.contact_type`. The API field is `contactType`.
- **Migration:** `migrations/017_contact_type.sql`, additive (`ADD COLUMN IF NOT EXISTS`), with a `CHECK (contact_type IN ('driver','broker'))`.
  - Script: `scripts/migrate-contact-type.js`. npm script: `migrate:contact-type`.
  - Deploy-check message, verbatim: `Migration 017 (contact type) has not run: phone_contacts.contact_type is missing (npm run migrate:contact-type).`
- **Open rules apply only when** the profile kind is `dispatcher` AND either:
  - the direction is `outbound`; or
  - the call is inbound, the caller ID is verified (`StirVerstat === "TN-Validation-Passed-A"`, the existing `VERIFIED_CALLER`), exactly one saved contact in the workspace has that number, and its `contact_type` is `driver` or `broker`.

  Everything else is closed. A failed or slow lookup is closed.
- **Closed prompts are unchanged:** the receptionist and support kinds, and closed dispatcher calls, produce byte-identical system text to today. The existing fixtures `tests/receptionist/fixtures/legacy-rules.txt` and `jack-rules-before-3a.txt` must still pass untouched.
- **Lookup timing:** the type is read in the same query as the caller notes, inside the existing `NOTES_TIMEOUT_MS` (300 ms). No new query on the inbound path.
- **Independent of memory:** the contact-type trust does not depend on `MEMORY_ENABLED`. Today `stirVerstat` reaches the token only when memory is on, so the type decision is made in the webhook, not from `stirVerstat`.
- **Inbound call-context line**, verbatim (with `driver` or `broker`): `This caller is a saved driver of ours, and their caller ID is verified.` / `This caller is a saved broker of ours, and their caller ID is verified.`
- **The dispatch paragraph must say all of the following** (wording otherwise free, spec 4.2):
  1. Discuss anything about this person's loads and work with us: pickup and delivery, appointments, addresses, load and reference numbers, rates, the driver's pay and settlements, documents, problems.
  2. Share only what you know about this person (brief, notes, history), never anything about another driver, broker or load.
  3. On a call you placed, first confirm you are speaking to the person you called. If not, discuss nothing about the load, rates or pay, ask for a good time, and end the call.
  4. Never accept or confirm a change of bank or payment details. Take it down, say a person will confirm it directly, and put it in the summary.
  5. Do not agree a new rate, or book, accept or decline a load, unless the brief says to.
- **`OWNER_CONTEXT_RULES` on an open call** names the dispatch rules in place of "the fraud rules". On a closed call it is unchanged.
- **Email:** an outbound call emails only when its final outcome is `urgent`. App-set outcomes (voicemail, no answer, fax) and other outbound outcomes send nothing. Inbound behaviour is unchanged.
- **Tests:** run with Node 22: `PATH=$HOME/.nvm/versions/node/v22.20.0/bin:$PATH`. The system Node 26 breaks `twilio`. Postgres suites need `TEST_DB_URL` and run with `--runInBand`.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The drawer saves a contact without the type.** `AboutPerson.jsx` PUTs every field and today knows nothing of `contactType`. A PUT whose body has no `contactType` key must keep the stored type. Only an explicit `null` or `""` clears it. Tested in Task 1 and used in Task 5.
2. **A number on two contacts, one marked Driver:** closed, with no type in the token (Task 2).
3. **A marked driver whose call arrives as B, C, or with no `StirVerstat`:** closed. With `MEMORY_ENABLED=false`, a verified marked driver is still open (Task 2).
4. **A verified, marked driver calling Jenny's receptionist line:** closed prompt, and no call-context line (Task 3).
5. **An outbound call ending `urgent` on a profile with no alert email and no global address:** no throw, no email. Outbound `message` or `voicemail`: no email (Task 4).

---

### Task 1: Contact type in the database and the contacts API

**Files:**
- Create: `migrations/017_contact_type.sql`, `scripts/migrate-contact-type.js`
- Modify: `package.json` (scripts), `src/deployCheck.js` (`SCHEMA_SQL` and the problem list), `src/contacts.js` (`columns`, `validate`, POST, PUT)
- Test: `tests/contacts.test.js`, `tests/deployCheck.test.js`

**Interfaces:**
- Produces:
  - column `phone_contacts.contact_type text NULL CHECK (contact_type IN ('driver','broker'))`;
  - every contact JSON row includes `contact_type`;
  - POST and PUT accept `contactType`.

- [ ] **Step 1: Write the failing tests** (in `tests/contacts.test.js`, using its existing mocked-pool style):
  - `POST with contactType "driver" inserts contact_type = 'driver'`: assert the INSERT params include `"driver"`.
  - `POST without contactType inserts NULL`.
  - `POST with contactType "dispatcher" is 400` with `{ error: "Invalid contact type." }`.
  - `POST with contactType 5 is 400` (same error).
  - `PUT without a contactType key keeps the stored type`: assert the UPDATE leaves `contact_type` as it is (for example `contact_type = COALESCE($8, contact_type)`, with a flag telling absent from clear, or a separate statement shape). The SQL shape is the implementer's choice; the test asserts the row returned keeps `"broker"` when the mock row had `"broker"` and the body had no key.
  - `PUT with contactType null clears it`, and `PUT with contactType "" clears it`.

  In `tests/deployCheck.test.js`: a missing `contact_type_column` yields exactly `Migration 017 (contact type) has not run: phone_contacts.contact_type is missing (npm run migrate:contact-type).`

- [ ] **Step 2: Run the tests and confirm they fail.**
  Run: `npx jest tests/contacts.test.js tests/deployCheck.test.js`
  Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - The migration has the same shape as `016_memory.sql`: `BEGIN`, `SET LOCAL lock_timeout = '5s'`, `ALTER TABLE phone_contacts ADD COLUMN IF NOT EXISTS contact_type text`, then the CHECK constraint added only if missing (a `DO $$ … $$` guard on `pg_constraint`, name `phone_contacts_contact_type_check`), then `COMMIT`.
  - The script copies `scripts/migrate-memory.js` with the file name and messages changed: "Contact type schema is ready." and "Contact type migration failed:".
  - `validate` returns `values.contactType`, which is one of:
    - `undefined` when the key is absent;
    - `null` for `null` or `""`;
    - `"driver"` or `"broker"`.

    Anything else gives `{ error: "Invalid contact type." }`.
  - Add `contact_type_column` to `SCHEMA_SQL`, and the problem with the verbatim message.

- [ ] **Step 4: Run the tests and confirm they pass.**
  Run: `npx jest tests/contacts.test.js tests/deployCheck.test.js`
  Expected: PASS.

- [ ] **Step 5: Run the migration against the test database** and confirm it is rerunnable.
  Run twice: `DB_URL=$TEST_DB_URL node scripts/migrate-contact-type.js`
  Expected: "Contact type schema is ready." both times.

- [ ] **Step 6: Commit.**
  `git add migrations/017_contact_type.sql scripts/migrate-contact-type.js package.json src/deployCheck.js src/contacts.js tests/contacts.test.js tests/deployCheck.test.js && git commit -m "Contacts: a Driver or Broker type (migration 017)"`

---

### Task 2: Decide open or closed for a call

**Files:**
- Modify:
  - `src/receptionist/kinds.js`: add `openDispatch`.
  - `src/receptionist/store.js`: `findContact` also selects `contact_type`.
  - `src/receptionist/twiml.js`: `callerNotesFor` becomes `callerFor`, returning notes and type; the token gains `contactType`.
- Test: `tests/receptionist/kinds.test.js`, `tests/receptionist/twiml.test.js`, `tests/receptionist/store.test.js`

**Interfaces:**
- Produces:
  - `openDispatch({ kind, direction, contactType }) -> boolean`, exported from `src/receptionist/kinds.js`. It is true only when `kind === "dispatcher"` and (`direction === "outbound"` or `contactType` is `"driver"` or `"broker"`).
  - The call token's context gains `contactType: "driver" | "broker"`, present only for a verified caller (`StirVerstat === VERIFIED_CALLER`) with exactly one contact carrying that type. The token is built the same way for every profile kind; `openDispatch` is what ignores it for non-dispatchers.
  - `findContact` rows gain `contact_type`.

- [ ] **Step 1: Write the failing tests.**
  - `kinds.test.js`, one `openDispatch` table test:
    - `dispatcher` / `outbound` / undefined → true
    - `dispatcher` / `inbound` / `driver` → true
    - `dispatcher` / `inbound` / `broker` → true
    - `dispatcher` / `inbound` / undefined → false
    - `dispatcher` / `inbound` / `"other"` → false
    - `receptionist` / `inbound` / `driver` → false
    - `receptionist` / `outbound` → false
    - `support` / `outbound` → false
  - `twiml.test.js`, asserting on the decoded token context:
    1. Verified A, one contact `driver` → `contactType: "driver"`.
    2. Verified A, one contact, type NULL → no `contactType`.
    3. Verified A, two contacts (count 2), the first `driver` → no `contactType`, and no notes (as today).
    4. `StirVerstat` `"TN-Validation-Passed-B"` with one `driver` contact → no `contactType`.
    5. `StirVerstat` absent → no `contactType`.
    6. `MEMORY_ENABLED` false, verified A, one `driver` → `contactType: "driver"` (Review Focus 3).
    7. The contact read never resolves (fake timers past 300 ms) → no `contactType`, and the call still gets its TwiML.

- [ ] **Step 2: Run the tests and confirm they fail.**
  Run: `npx jest tests/receptionist/kinds.test.js tests/receptionist/twiml.test.js tests/receptionist/store.test.js`
  Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - `callerFor(workspaceId, body) -> Promise<{ notes: string, contactType: "driver" | "broker" | null }>` keeps `callerNotesFor`'s rules exactly: verified, a callable number, a count of 1, the 300 ms timeout, never throws. It reads the type from the same `findContact` row.
  - `agentTwiml` mints `...(caller.notes ? { callerNotes: caller.notes } : {})` and `...(caller.contactType ? { contactType: caller.contactType } : {})`.
  - Update the comments that describe the notes rule.

- [ ] **Step 4: Run the tests and confirm they pass.**
  Run: the same command.
  Expected: PASS.

- [ ] **Step 5: Commit.**
  `git commit -m "Agents: carry a verified caller's Driver/Broker type; openDispatch decides open calls"`

---

### Task 3: The open dispatch prompt

**Files:**
- Modify:
  - `src/receptionist/prompt.js`: `buildSystem`, a new `dispatchRules`, an open-call variant of `OWNER_CONTEXT_RULES`, and `callContext` gains `contactType`.
  - `src/receptionist/agent.js`: `requestParams` and `createAgent` take `open`.
  - `src/receptionist/server.js`: `startSession` computes `open`.
  - `src/receptionist/session.js`: `currentCallContext` passes `contactType` when open.
- Test: `tests/receptionist/prompt.test.js`, `tests/receptionist/promptOutbound.test.js`, `tests/receptionist/agent.test.js`, `tests/receptionist/server.test.js`

**Interfaces:**
- Consumes: `openDispatch` and the token's `contactType` (Task 2).
- Produces:
  - `buildSystem(profile, direction = "inbound", { open = false } = {})`;
  - `requestParams(config, profile, direction = "inbound", { open = false } = {})`;
  - `createAgent({ client, config, profile, direction, open = false, lookup })`;
  - `callContext({ ..., contactType })`, which adds the verbatim Global Constraints line when `contactType` is set.

- [ ] **Step 1: Write the failing tests.**
  - `prompt.test.js`:
    - **Closed is unchanged:** `buildSystem(dispatcherProfile, "inbound")` and `buildSystem(dispatcherProfile, "inbound", { open: false })` equal today's text exactly. The receptionist fixtures still match.
    - **Open swaps the paragraph:** `buildSystem(dispatcherProfile, "inbound", { open: true })` does not contain the fraud paragraph's sentence `do not discuss the details of a specific load, rate, payment or account`. It does contain markers for each of the five dispatch points; assert on short phrases chosen by the implementer and kept in the test (for example `bank or payment details`, `confirm you are speaking to the person you called`). Its owner-context paragraph no longer says `the fraud rules`.
    - **Open never reaches the receptionist:** `buildSystem(receptionistProfile, "inbound", { open: true })` equals the closed text. Open is decided by `openDispatch`, but `buildSystem` also refuses it for non-dispatchers as a second guard.
    - **Call-context line:** `callContext({ ...base, contactType: "driver" })` contains `This caller is a saved driver of ours, and their caller ID is verified.`; with `"broker"` it contains the broker line; without it, neither line.
  - `promptOutbound.test.js`: `buildSystem(dispatcherProfile, "outbound", { open: true })` contains the dispatch markers and uses the outbound preamble.
  - `agent.test.js`: `requestParams(config, dispatcherProfile, "outbound", { open: true }).system` contains a dispatch marker. `requestParams(config, dispatcherProfile)` does not.
  - `server.test.js`: a dispatcher session whose token has `contactType: "driver"` builds its agent with `open: true`. A receptionist session with the same token gets `open: false` (Review Focus 4). An outbound dispatcher session gets `open: true`. Assert on the `createAgent` mock's arguments.

- [ ] **Step 2: Run the tests and confirm they fail.**
  Run: `npx jest tests/receptionist/prompt.test.js tests/receptionist/promptOutbound.test.js tests/receptionist/agent.test.js tests/receptionist/server.test.js`
  Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - `dispatchRules()` returns the dispatch paragraph described in Global Constraints. In `buildSystem`, when `open && profile.kind === "dispatcher"`, push `dispatchRules()` in place of `fraudRules(profile)`, and use the open-call owner-context text.
  - `startSession` computes `open = openDispatch({ kind: profile.kind, direction, contactType: context.contactType })` and passes it to `createAgent`. `session.js` passes `contactType` to `callContext` only when the session's profile kind is `dispatcher`.

- [ ] **Step 4: Run the full receptionist and outbound suites.**
  Run: `npx jest tests/receptionist tests/outbound`
  Expected: PASS, with the fixtures untouched.

- [ ] **Step 5: Commit.**
  `git commit -m "Sam: open dispatch rules for the person he calls and verified marked callers"`

---

### Task 4: Urgent alert on calls an agent places

**Files:**
- Modify: `src/receptionist/finalize.js` (the `email` closure); `src/receptionist/alertEmail.js` (`body`)
- Test: `tests/receptionist/finalize.test.js`, `tests/receptionist/alertEmail.test.js`

**Interfaces:**
- Consumes: the row fields that exist today. Outbound rows carry `direction: "outbound"`, `brief`, and `details.briefAnswers` (`[{ question, answer }]`, where `answer` may be null).

- [ ] **Step 1: Write the failing tests.**
  - `finalize.test.js`:
    - An outbound call whose summary outcome is `urgent` calls `sendCallEmail` once.
    - Outbound `message` → no email.
    - Outbound with the app outcome `voicemail` → no email.
    - Inbound `urgent` → one email, as today.
    - Outbound `urgent` where `sendCallEmail` returns false (no address) → finalize resolves without throwing (Review Focus 5).
  - `alertEmail.test.js`: for an outbound row with `brief: "Confirm pickup for load 4471"` and `details.briefAnswers: [{ question: "Pickup time", answer: "8 AM" }, { question: "Trailer", answer: null }]`, the body contains:
    - a `BRIEF` section with the brief text;
    - a `BRIEF ANSWERS` section with `- Pickup time: 8 AM` and `- Trailer: not answered`.

    An inbound row's body has neither section.

- [ ] **Step 2: Run the tests and confirm they fail.**
  Run: `npx jest tests/receptionist/finalize.test.js tests/receptionist/alertEmail.test.js`
  Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - The early return becomes: return when outbound and the row's outcome is not `urgent`. Update its comment.
  - `body` adds the two sections after SUMMARY when `row.direction === "outbound"`.

- [ ] **Step 4: Run the tests and confirm they pass.**
  Run: the same command.
  Expected: PASS.

- [ ] **Step 5: Commit.**
  `git commit -m "Placed calls: email the owner when one ends urgent, with the brief and answers"`

---

### Task 5: Type in the Contacts page and the drawer

**Files:**
- Create: `frontend/src/contactType.mjs`
- Modify: `frontend/src/Contacts.jsx` (the form select and a list tag); `frontend/src/AboutPerson.jsx` (the select in its contact form; save sends `contactType`)
- Test: `tests/contactType.test.js`

**Interfaces:**
- Consumes: the API from Task 1 (`contact_type` on rows; `contactType` on POST and PUT).
- Produces:
  - `CONTACT_TYPES = [{ value: "", label: "None" }, { value: "driver", label: "Driver" }, { value: "broker", label: "Broker" }]`;
  - `contactTypeLabel(value) -> "Driver" | "Broker" | ""`;
  - `contactTypeBody(value) -> "driver" | "broker" | null`.

- [ ] **Step 1: Write the failing test** (`tests/contactType.test.js`, importing the `.mjs` the way `tests/listenAudio.test.js` does):
  - `contactTypeLabel("driver") === "Driver"`, `contactTypeLabel("broker") === "Broker"`, and `contactTypeLabel(null) === ""`.
  - `contactTypeBody("") === null` and `contactTypeBody("broker") === "broker"`.

- [ ] **Step 2: Run the test and confirm it fails.**
  Run: `npx jest tests/contactType.test.js`
  Expected: FAIL.

- [ ] **Step 3: Implement.**
  - **Contacts.jsx:** `emptyContact` gains `contactType: ""`, and editing loads it from `contact.contact_type || ""`. A "Type" `<select>` from `CONTACT_TYPES` sits beside Company. The save body sends `contactType: contactTypeBody(form.contactType)`. A list row shows a small tag with `contactTypeLabel` when set, styled like the existing muted labels.
  - **AboutPerson.jsx:** its contact form gets the same select. Its `save` sends `contactType` only when its form has the field.
    - The notes-only save path omits the key, so the server keeps the type (Review Focus 1).
    - The full form save sends `contactTypeBody(...)`.

- [ ] **Step 4: Run the test and build the frontend.**
  Run: `npx jest tests/contactType.test.js && npm run build`
  Expected: PASS, and the build succeeds.

- [ ] **Step 5: Commit.**
  `git commit -m "Contacts and drawer: choose Driver or Broker"`

---

### Task 6: Sam's texts and the README

**Files:**
- Modify: `docs/agents/sam-dispatcher.md`, `README.md`

- [ ] **Step 1: Update `docs/agents/sam-dispatcher.md`.**
  - **Answering instructions:**
    - "Jack answers the public line" becomes "Jenny answers the public line".
    - Use the same calm, matter-of-fact manner sentence as Jenny.
    - The rule "Do not discuss rates, settlements or payments, even for their own loads" becomes: when the call context says the caller is a saved driver or broker with a verified caller ID, follow the dispatch rules; otherwise take a message and promise the callback.
  - **New "Placing calls" section:** the instructions verbatim from the spec's Appendix A. Disclosure is "In the opening sentence".
  - **Field table:**
    - Voice `dTqqnmNMKYl0Y5SqbNOz`.
    - Line: 5160 ("Dispatch").
    - Knowledge: a copy of the live receptionist knowledge, with the heading "what Sam knows".
  - **Decisions list:** the spec's [owner] and [my call] items that affect Sam's behaviour.

- [ ] **Step 2: README.** Under the AI agents section, a short subsection "Driver and Broker contacts":
  - what the type does (dispatcher agents only, a verified caller ID, one contact per number, the email on an urgent placed call);
  - migration 017 and `npm run migrate:contact-type` in the deploy steps;
  - the allow list stays per number (`OUTBOUND_AI_TEST_CALLERS`).

- [ ] **Step 3: Run the full suite.**
  Run: `npm test`
  Expected: PASS.

- [ ] **Step 4: Commit.**
  `git commit -m "Docs: Sam's dispatcher texts; Driver and Broker contacts"`

---

## After the build: go-live (controller, with the owner's go-ahead; not a subagent task)

1. **Migration 017:**
   - back up iwd_database on nk-homeserver (`pg_dump -Fc`);
   - apply `migrations/017_contact_type.sql` with `psql -f`;
   - check the column.
2. **Deploy** with the workflow's steps (as for 3c). The deploy check now requires migration 017.
3. **Sam's texts:** the owner reviews and approves `docs/agents/sam-dispatcher.md`. Create Sam's profile through `createProfile` (dispatcher kind) with those texts and the voice. Switch 5160 to `ai_agent` with Sam's profile.
4. **Allow list:**
   - add `+16822135316` to `OUTBOUND_AI_TEST_CALLERS` in the server `.env` (back it up first);
   - recreate the container;
   - update the local `.env` and the GitHub secret to match.
5. **Run the spec's section 4.5 tests in order:**
   1. answered: 682 unmarked, then Driver, then Broker;
   2. placed: Sam calls 682 with a brief;
   3. placed urgent: the email arrives.
6. **Real numbers:** add each driver's and broker's number to the allow list as the owner gives them.
