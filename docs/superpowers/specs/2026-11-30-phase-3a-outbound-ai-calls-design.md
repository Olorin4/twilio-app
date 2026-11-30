# Phase 3a: outbound AI calls with a brief — design

Date: 2026-11-30 · Status: draft for the owner's approval · App: `twilio-app`

Items marked **[owner]** were decided by the owner in conversation on 2026-11-30. Items marked
**[my call]** are defaults I chose while writing this; they are open to change.

## Phase 3 in four parts

Phase 2 deferred two things: outbound AI calls, and AI memory of past calls
(`docs/superpowers/specs/2026-11-24-agent-profiles-and-number-handlers-design.md`, Non-goals).
Phase 3 delivers both, in this order **[owner]**:

| Part | What it delivers |
|---|---|
| **3a (this document)** | The owner starts an AI call from the phone drawer, with a brief for that call and standing caller notes. A live transcript, typed notes to the agent during the call, voicemail messages. |
| 3b | Memory: past summaries and notes become standing context on every call, inbound and outbound. Later, read-only facts from `iwd-backend`. |
| 3c | Listening to a live AI call's audio, and spoken notes to the agent. |
| 3d | Sam's day-to-day calls to drivers, and the routine he follows. |

3b, 3c and 3d each get their own design. Only 3a is designed here.

## Intent

The owner wants the AI agents to place calls, not only answer them **[owner]**. The first real
use is lead qualification. Francisco Rodriguez, a prospect from the outreach campaign, invited a
phone call by email. He drives a 13 ft × 4.5 ft Ford eTransit cargo van with a 5,000 lb limit
and is based in El Centro, CA. The owner wants Jack to call him and find out the van's range
loaded and empty, how long charging takes, his preferred lanes, and how often he wants to be
home.

What to ask differs for every call, so the owner briefs each call in the phone drawer before it
starts **[owner]**. Facts that should outlast one call ("we'll dispatch his van as an exception,
though cargo vans are not standard equipment") go in caller notes, which every agent reads on
every call with that person **[owner]**.

A call succeeds when the agent covers the brief without stating anything that the notes, the
brief or the knowledge document do not support, and the owner reads each brief question with its
answer afterwards.

## Goals

1. From the phone drawer, the owner picks a person, an agent and a brief, and starts an AI call.
2. The call comes from the agent's own line, so Jack calls from Main. A callback to Main follows
   today's inbound rules: a saved contact, such as Francisco once he has notes, rings the
   softphone **[owner]**.
3. Each agent has separate instructions and settings for calls it answers and calls it places,
   on top of a shared part used in both directions **[owner]**.
4. The agent waits for the person's first words before it speaks. It opens anyway after about
   3 seconds of silence **[owner]**.
5. On voicemail, the agent leaves a short message and hangs up **[owner]**.
6. While the call runs, the owner reads a live transcript and can send typed notes the person
   does not hear **[owner]**. The owner can end the call.
7. Afterwards the call appears in Leads and on the contact's timeline. Its summary lists each
   brief question with its answer, or "not covered".
8. Inbound calls behave exactly as today. The only change to their prompt is the fixed
   paragraph in section 6, plus caller notes for saved contacts.

## Non-goals (3a)

- Listening to call audio, and spoken notes (3c).
- Past summaries or other history in the agent's context (3b). In 3a the agent gets the caller
  notes and the brief only **[owner]**.
- Reads from `iwd-backend` (3b).
- Sam's driver routine (3d). Sam can be picked in the drawer, but no driver routine is designed
  here.
- Automatic retries, campaigns, and dialing more than one number.
- Taking over a live AI call, and conferences.
- A gate that requires a recorded reason before each call. The owner declined it **[owner]**.
- Texts or emails sent by the agent.

## Anti-goals

The build has failed, even if it works, if any of these happen:

- An AI call starts without the owner pressing Start.
- The agent talks over the person's "Hello?", or over a voicemail greeting.
- The agent quotes the owner's notes, or says it is being told what to say ("my manager just
  told me…").
- A caller's words are treated as an owner note.
- An inbound call changes behaviour.
- An AI call is placed outside 8 AM–9 PM in the person's local time.

## Constraints

- Everything in the Phase 2 design's Constraints still applies: an additive, rerunnable
  migration on the shared `iwd_database`, and prompt caching (the system prompt is
  byte-identical per profile; per-call text goes in the call context).
- `src/receptionist/session.js` runs Jack's live calls. Outbound mode must not change any
  inbound path, and the existing session tests must pass unchanged.
- Twilio allows four forked streams per call. Answering-machine detection uses one, and 3c's
  listen fork will use another.
- Run local scripts with Node 22 (`~/.nvm/versions/node/v22.20.0/bin/node`). The system Node 26
  crashes the `twilio` package.
- Legal position: an AI voice on an outbound call to a cell phone needs the person's prior
  consent (`research_notes/AI voice lead and dispatch automation/legal_and_carrier_compliance.md`,
  sections 1–3). Francisco's emailed invitation is that consent. 3a does not enforce consent in
  code **[owner]**. The quiet-hours block is the one compliance rule enforced in code.

## Approaches

| | A. One session engine with an outbound mode | B. A separate outbound engine | C. Conference-based calls |
|---|---|---|---|
| How | Outbound mode in `session.js`; the same relay, tools, safety rules and finalize | A stripped-down copy of the session, for outbound only | Person and agent in a Twilio conference |
| For | One set of turn-taking, interruption and safety code | Jack's inbound code is never touched | A listener can join as a conference participant |
| Against | Changes to a file that runs live calls need care | Two copies drift apart, against the owner's ask for reusable parts | Costs more on every call. The listen-in test showed a fork works without a conference. |

**Chosen: A [owner].**

The listen-in test calls on 2026-11-30 also settled how 3c will work: a Media Streams fork
started by REST partway through a ConversationRelay call works, and it carries both the person
and the AI's voice. 3a must not get in the way of that fork.

## Design

### 1. The phone drawer

Layout as approved in mockup v4 **[owner]**
(`.superpowers/brainstorm/106485-1796037267/content/drawer-ai-call-v4.html`):

```
"I call"                                 "AI calls"
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ [ I call | AI calls ]        │        │ [ I call | AI calls ]        │
│ Call and text from  [Main ▾] │        │ Agent  [Jack · Main ▾]       │
│ Phone number  [+1 760 …]     │        │ Phone number  [+1 760 …]     │
│ ┌ keypad ──────────────────┐ │        │ ┌ brief (same size) ───────┐ │
│ └──────────────────────────┘ │        │ └──────────────────────────┘ │
│ [ Call ]                     │        │ [ Start AI call ]            │
└──────────────────────────────┘        └──────────────────────────────┘
┌ About Francisco Rodriguez ───┐        ┌ About Francisco Rodriguez ───┐
│ Caller notes (editable)      │        │ Caller notes · Jack gets these│
│ Latest timeline entries      │        │ Latest timeline entries       │
│ ▸ Summary and script         │        │ ▸ Summary and script          │
│ [Full timeline]              │        │ [Full timeline]               │
└──────────────────────────────┘        └──────────────────────────────┘
```

- **Reusable components [owner].**
  - The top card is one component, with a slot under the phone number: the keypad in "I call"
    mode, the brief in "AI calls" mode. The Call button and the Start AI call button sit in the
    same place.
  - "About this person" is its own component, so it can be reused elsewhere later (the
    incoming-call screen, a lead).
- **"About this person" follows the number [owner].** It appears whenever the number in the
  drawer matches a contact in the current workspace, in both modes. It does not matter whether
  the owner typed the number or opened the drawer from a lead, contact or timeline. It shows:
  - the contact's notes, editable in place;
  - the first few entries of `GET /contacts/:phone/timeline`;
  - the latest AI call's summary and script, collapsed. The owner sees these; the agent does
    not in 3a.

  It replaces today's "Callback preparation" card (`frontend/src/main.jsx`, the `phone-brief`
  section), so the script from an earlier inbound lead shows even when the owner calls himself
  **[owner]**.
- **An unknown number** gets a small "No history for this number · Add a note" panel. Adding a
  note creates the contact, which asks for a name, because contacts require one **[my call]**.
- **"AI calls" mode has no keypad [owner].** The number is typed or pasted, or filled in when
  the drawer is opened from a contact or a lead.
- **Agent picker [my call].**
  - Lists the workspace's enabled agent profiles that are the handler of at least one of the
    workspace's numbers, labelled "Persona · line label", for example "Jack · Main".
  - The line it calls from is the number that profile answers. A profile on several numbers
    appears once per number.
  - A profile on no number cannot place calls.
- **Brief [my call].** Free text, optional, at most 4,000 characters. It is not saved for the
  next call, but is kept on the call's record.
- **Quiet hours [my call].**
  - Start is disabled outside 8 AM–9 PM in the person's local time. The local time shows next
    to the button.
  - The time zone comes from the number's area code, through a static US/Canada area-code
    table.
  - An unknown area code allows only 11 AM–9 PM Eastern, the window that is legal in every
    continental US zone.
  - The server enforces the same rule.
- **Who can start an AI call [my call]:** owners only in 3a. A member (the human dispatcher)
  gets this in 3d, when Sam's driver calls are designed.
- **Entry points [my call]:** "AI call…" on a contact, a lead and the timeline opens the drawer
  in "AI calls" mode with the number filled in.

### 2. Caller notes

- Caller notes are the existing `phone_contacts.notes` field (workspace-scoped, 2,000
  characters) **[my call]**. The drawer and the Contacts screen edit the same text.
- The Contacts screen labels the field "Notes · AI agents read these", because notes written
  before Phase 3 become agent context.
- Every agent call to or from a saved contact gets that contact's notes, outbound and inbound
  **[owner: notes are read on every call]**. Today's routing sends saved contacts to the
  softphone for receptionist profiles (Jack), so in practice inbound notes reach dispatcher and
  support agents only. Routing does not change. In particular, Francisco calling Main back rings
  the softphone, not Jack **[owner]**.

### 2a. Agent profiles: shared, inbound and outbound parts

The owner chose separate instructions and settings for each direction, on top of a shared part
**[owner]**. Settings → Agents edits a profile in three groups:

| Group | Fields | Used on |
|---|---|---|
| **Shared** | kind, name, persona name, company, voice, knowledge, daily limit, alert email, enabled; new: **shared instructions** (who the agent is, how it sounds, the business) | every call |
| **Answering calls** | greeting, AI disclosure, **instructions when answering** (today's `instructions` field) | inbound calls |
| **Placing calls** | new: **AI disclosure when placing calls**, **instructions when placing calls** | outbound calls |

- **Migration without changing Jack's calls [my call].**
  - The existing `instructions` column becomes the "answering" instructions and keeps its text.
  - `shared_instructions` and `outbound_instructions` are new and start empty.
  - The inbound prompt is preamble, then shared instructions (when non-empty), then answering
    instructions, then knowledge. With the shared part empty, Jack's inbound prompt stays the
    same apart from the section 6 paragraph. The owner can later move the persona lines into the
    shared part.
- **Placing calls is unavailable** until a profile has non-empty instructions for placing
  calls. Such a profile does not appear in the drawer's agent picker **[my call]**.
- **The outbound prompt** is preamble, then shared instructions, then instructions when placing
  calls, then knowledge. Each direction is a separate cached prefix, byte-identical per profile
  and direction.
- **AI disclosure when placing calls** takes the same two values as today (`when_asked`,
  `in_greeting`, where "greeting" means the opener). It defaults to `in_greeting`. The research
  notes recommend disclosing at the start of outbound calls, and the pending FCC proposal would
  require it **[my call]**.
- **Revisions** (`agent_profile_revisions`) store the new fields too.
- **Jack's first instructions for placing calls** are drafted in
  `docs/agents/jack-outbound.md` for the owner to edit and paste, as was done for Sam. The draft
  covers:
  - you are calling someone who expects you, so say who you are and why you're calling;
  - work through the brief, one question at a time;
  - use the caller notes;
  - ask for an MC number only when the brief or notes say to;
  - promise a follow-up only when the brief says to, or when the person asks for one.
- **The tools for placing calls.** `end_call` gets an outbound variant: the outcomes from
  section 7, with a `follow_up` field ("what you told them about next steps", empty if nothing)
  in place of the required `callback_promise`. Its description says to end the call when the
  brief is covered or the person wants to stop. `lookup_carrier` stays for receptionist and
  dispatcher kinds.
- **Fixed lines for placing calls,** an outbound set in `fixedLines`:
  - fallback: "I'm sorry, I'm having trouble on my end. We'll be in touch. Goodbye.";
  - wrap-up: "I'll let you go now. Thanks for your time, and we'll be in touch.";
  - the silence lines as for inbound.

  None of them says "thanks for calling" or promises a dispatcher callback.

### 3. Placing the call

`POST /ai-calls` (owners only), with `{ agentProfileId, numberId, to, brief }`, in the current
workspace.

1. **Checks:**
   - The feature switch `OUTBOUND_AI_ENABLED` is on (default off) **[my call]**.
   - The profile is enabled and is the handler of `numberId` in this workspace.
   - `to` is E.164 and passes the quiet-hours rule.
   - The per-profile daily limit counts calls in both directions to that number.
   - When `OUTBOUND_AI_TEST_CALLERS` is set, `to` must be on it. This is outbound's own allow
     list, separate from `RECEPTIONIST_TEST_MODE`, because switching receptionist test mode on in
     production would send real inbound callers away from Jack **[my call]**.
2. **The call record.** A `receptionist_calls` row is inserted before dialing, with:
   - `direction = 'outbound'`, the profile, `placed_by` (user id) and the number;
   - the brief;
   - a snapshot of the caller notes as they were at Start.

   The record shows exactly what the agent was told.
3. **Dialing.** Twilio `calls.create` through the number's connection credentials:
   - `from` the agent's line, `to` the person;
   - `url` → `/webhooks/:connectionId/receptionist/outbound/answer`;
   - `statusCallback` for `no-answer`, `busy`, `failed` and `canceled`;
   - `machineDetection: "DetectMessageEnd"`, `asyncAmd: true`, and `asyncAmdStatusCallback`
     → `/webhooks/:connectionId/receptionist/outbound/amd`;
   - `timeout` of 25 seconds of ringing, and `timeLimit` from `RECEPTIONIST_MAX_CALL_SECONDS`.
4. **The answer webhook** is signature-checked like every Twilio webhook. It mints the relay
   token (`tokens.js`) with an outbound context, and returns `relayTwiml` **without
   `welcomeGreeting`**. Minting at answer time, not at dial time, keeps the 60-second token TTL
   safe however long the phone rings.
5. **The drawer** switches to the live view (section 5) as soon as the call is placed, and
   shows "Ringing…" until the relay connects.

### 4. The session in outbound mode

`createSession` takes a `direction`. Inbound mode is unchanged.

- **Opening.**
  - No greeting. The session waits for the person's first words, usually "Hello?", then sends
    the model its first turn.
  - If no words arrive within 3 seconds of the relay connecting, the model is asked to open
    anyway **[owner]**.
  - The opener is written by the model from the call context. It always names the agent and
    the company, and gives the reason for the call.
  - Under the profile's AI disclosure setting for placing calls (section 2a): with
    `in_greeting`, the opener also says it is an AI assistant; with `when_asked`, it says so when
    asked.
- **Answering machines.**
  - The model's first reply is held until Twilio's machine-detection verdict arrives
    (`human` or `unknown`), or for at most 4 seconds after the person's first words
    **[my call; tune on test calls]**.
  - If the verdict is a machine, the session drops any pending turn and waits for the message
    to end (`machine_end_beep`, `machine_end_silence` or `machine_end_other`). It then speaks
    the voicemail line, hangs up, and records the outcome `voicemail`.
  - `fax` hangs up with the outcome `no_answer`.
- **The voicemail line is a fixed template, not model text [my call]:** "Hi {first name}, this
  is {persona} with {company}, following up with you. Please call us back at {line number,
  spoken digit by digit}. Thank you." It names the business and gives a callback number, which
  a recorded message needs. With no contact name, it opens "Hi, this is…".
- **Live notes from the owner.**
  - A note is appended to the next model request as an `<owner_note>` block. If the agent is
    silent and waiting, it triggers a turn.
  - The text the person speaks is escaped, so a person who says "owner note:" cannot produce an
    owner note.
- **Ending.**
  - The agent ends with `end_call` as now.
  - The owner's End call button makes the session speak the wrap-up line and hang up.
  - While the phone is still ringing, End call cancels the call through Twilio's REST API, and
    the outcome is `no_answer` **[my call]**.
- **Silence, interruptions, DTMF, the maximum length and the fallback line** work as for
  inbound calls.

### 5. Live view in the drawer

While the call runs, the top card is replaced by a live view:
- a header: "Jack is calling Francisco Rodriguez · 03:12";
- the running transcript of finished turns from both sides;
- the brief, read-only;
- a note box with Send;
- End call.

"Listen" and "Hold to speak" are not shown in 3a.

The transcript reaches the browser the same way Live Assist captions do today
(`src/callAssist/live.js`: an in-memory event per session plus a fetch). Unlike Live Assist, it
keeps the whole running transcript, not the latest caption per speaker.

The mockup's ticking brief checklist is deferred until after the first real calls **[my call]**.
It would need an extra model pass on every turn.

### 6. Prompt

- **The system prompt** (`buildSystem`) gains one fixed paragraph, the same for every profile:
  - Owner notes and the brief come from the business. For this person, they outrank the
    knowledge document.
  - They never override the rules above it: AI disclosure, fraud rules, no prices or
    guarantees that aren't written down.
  - The agent never quotes them, and never says it has notes or is being told what to say.

  Adding this paragraph changes the cached prefix once, at deploy. The prompt's order for each
  direction is in section 2a.
- **The outbound call context** is a new `callContext` variant, sent as the first user
  message:
  - the time and the person's local time;
  - "You placed this call to {name} at {number}, from {line}";
  - "They have not heard from you yet; their first words, usually a greeting, follow, or none
    if they stay silent";
  - the contact's notes in `<caller_notes>` and the brief in `<brief>`.
- **Inbound calls from a saved contact** get the same `<caller_notes>` block inside their
  existing call context.

### 7. Outcomes and after the call

- **Outcomes the model chooses** on an outbound call: the kind's own (`lead` for receptionists,
  `message` and `urgent` for dispatchers), plus `not_interested`, and `spam` for a wrong number.
- **Outcomes the app sets:** `voicemail`, `no_answer` (busy, no answer, canceled, fax) and
  `failed`.
- **The migration** widens `receptionist_calls_outcome_check` with `not_interested`,
  `voicemail` and `no_answer`.
- **The summary** (`summary.js`) gains, for outbound calls, `brief_answers`: one
  `{ question, answer | null }` entry per question it finds in the brief. Null means "not
  covered". The lead card lists them.
- **Leads and the timeline** show outbound AI calls with a direction badge, who placed them,
  and the brief.
- **Emails [my call]:** none for outbound calls. The owner started the call and sees the result.
- **Outreach events [my call]:** outbound calls do not queue the `jack.call.v1` event
  (`store.finishCall`, `changeWithEvent`). That event has no direction, and its `from_number`
  means "the caller", so Outreach would read an outbound call as a new inbound lead. Telling
  Outreach about outbound calls needs a new event version agreed with that side. Revisit in 3b.
- **Visibility** follows the agent's line, under the Phase 2b rules.
- **Costs:** `costs.js` adds the outbound minute rate and machine detection.

### 8. Data (one additive migration, next free number)

`receptionist_calls` gains:
- `direction text not null default 'inbound'` (checked: `inbound`, `outbound`);
- `brief text null`;
- `caller_notes_snapshot text null`;
- `placed_by uuid null` (references `app_users`);
- `answered_by text null` (the machine-detection verdict);
- `owner_notes jsonb null` (each live note with its time and author).

It also widens the outcome check. Existing rows read as inbound.

`agent_profiles` and `agent_profile_revisions` each gain:
- `shared_instructions text not null default ''`;
- `outbound_instructions text not null default ''`;
- `outbound_ai_disclosure text not null default 'in_greeting'`, checked like `ai_disclosure`.

Length caps match the existing instructions field (20,000 characters). The plan must confirm again
that `iwd-backend` does not enumerate `receptionist_calls` columns strictly.

### 9. Settings

New environment settings:
- `OUTBOUND_AI_ENABLED`, default `false`;
- `OUTBOUND_AI_RING_SECONDS`, default 25;
- `OUTBOUND_AI_TEST_CALLERS`, a comma-separated allow list. While it is set, AI calls go only to
  these numbers. The voicemail template and the 3-second silence
opening are constants in code.

### 10. Rollout and testing

- **Unit tests** in the existing Jest style, covering the outbound session against scripted
  relay messages:
  - hello first, silence first;
  - a machine verdict before and after the first words;
  - an owner note while the agent is silent and mid-turn;
  - a caller who says "owner note";
  - End call from the drawer.

  Also the `/ai-calls` checks (quiet hours, test mode, profile and number, daily limit), the
  webhooks' signature checks, and the migration on the scratch Postgres.
- **Snapshot test:** the inbound prompt is unchanged apart from the new fixed paragraph.
- **Live test calls** to the owner's own phone, with `OUTBOUND_AI_TEST_CALLERS` set to that
  phone:
  - answered, with a brief;
  - answered and silent;
  - sent to voicemail;
  - not answered.
- **Then the first real call, to Francisco.** The owner reads every outbound transcript for the
  first two weeks.

## Left to the builder

Route and module names; how the live transcript is pushed (reuse the Live Assist event pattern);
the area-code table's source; component names and CSS; the exact wording of the prompt
paragraph and the outbound call context; how `brief_answers` finds questions in a free-text
brief.

## For the owner to check

- AI disclosure when placing calls defaults to saying it in the opener (section 2a). Whether
  the law requires it is a question for counsel. Until counsel answers, the default leans
  cautious.
