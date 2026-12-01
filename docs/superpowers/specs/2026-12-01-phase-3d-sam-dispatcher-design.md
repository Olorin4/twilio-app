# Phase 3d: Sam, the AI dispatcher on the dispatch line

Status: approved by the owner on 2026-12-01. Decisions marked **[owner]** are the owner's own. Decisions marked **[my call]** are proposals the owner can change.

Phase 3 so far:
- **3a:** agents place calls with a brief.
- **3b:** agents remember past contact.
- **3c:** the Live now list, listening in, and spoken notes.

3d is the last part: "Sam's day-to-day calls to drivers, and the routine he follows". The earlier designs it builds on:
- `docs/superpowers/specs/2026-11-30-phase-3a-outbound-ai-calls-design.md`
- `docs/superpowers/specs/2026-11-30-phase-3b-memory-design.md`
- `docs/superpowers/specs/2026-11-30-phase-3c-listen-in-design.md`

## 1. Intent

The owner runs Iron Wing from Greece, so US daytime falls in his evening and night. Routine calls with the drivers and brokers we dispatch for take a dispatcher's time: confirming a pickup, chasing an ETA, asking for a POD, taking a broker's update. Sam, an AI dispatcher, should make and take these calls on his own line, the way a human dispatcher would. The owner keeps a line of his own, follows Sam's calls live when he wants to (3c), and reads the result of each call afterwards.

The routine itself is not designed here **[owner]**. The owner writes a brief before each call (3a), and the brief says what the call is about and carries the load details. Sam's standing instructions cover how to run any driver or broker call. The brief covers what this call is for.

What success looks like:
- Sam calls a driver with a brief and gets the answers.
- He talks about that driver's load like a dispatcher would, not like a front desk.
- A driver or broker we work with can call Sam back and get the same treatment.
- Anything urgent reaches the owner by email without him watching the app.

## 2. Decisions already made

1. **Load details come only from the brief, for now [owner].** Sam reads nothing from KelevoTMS or iwd-backend. What he knows about a person is: the brief, the owner's notes on the contact, and the 3b history (past calls, texts, AI call summaries and their briefs and answers, plus outreach's sales record).
2. **Sam's own line is 5160, both ways [owner].** +1 817 623 5160, labelled "Dispatch". Sam answers it, and places his calls from it. There is no "ring me first, then Sam" mode; that idea was dropped.
3. **The owner keeps his own line [owner].** +1 682 213 5316, labelled "Nick Kalas", bought on 2026-12-01. It rings his softphone and is in the A2P texting campaign. Done before this design.
4. **Sam may discuss everything about his assigned driver's or broker's loads [owner].** That covers pickup and delivery, appointments, addresses, load and reference numbers, rates, the driver's pay, documents and problems. He sees "his" people as follows (option A, chosen by the owner):
   - **On a call Sam places:** the person he calls is his assigned party for that call, whoever they are.
   - **On a call to 5160:** the caller is his assigned party when both of these hold:
     - the caller's number is a saved contact marked **Driver** or **Broker** **[owner]**;
     - the caller ID is verified (STIR/SHAKEN attestation A, the same rule as caller notes and memory).
   - **Any other caller to 5160** gets today's dispatcher behaviour: the fraud rules, message-taking, and a dispatcher callback.
5. **Urgent alert on Sam's placed calls [owner].** Today an AI call the owner places sends no alert email, because he reads its card. A call Sam places that ends with the outcome `urgent` now sends the usual alert email. Other outcomes still send none.
6. **Members do not start AI calls in 3d [my call].** The owner is the only user. When a human dispatcher joins, letting members start AI calls is its own small change.
7. **Sam's voice:** ElevenLabs `dTqqnmNMKYl0Y5SqbNOz`, chosen in the voice trials on 2026-12-01 **[owner]**.

## 3. Goals, non-goals, anti-goals

**Goals**
1. A contact can be marked **Driver** or **Broker**, both in the Contacts page and in the drawer's contact form.
2. A dispatcher-kind agent talking to its assigned party gets the open dispatch rules (section 4.2) in place of the fraud rules.
3. A placed call that ends `urgent` sends the alert email.
4. Sam exists as a profile and 5160 is his line. This is configuration, done after the deploy with the owner's go-ahead.

**Non-goals**
- Reading loads from any system. Scheduled or automatic calls, campaigns, and retries.
- A "ring me first, then the agent" line mode.
- Members starting AI calls.
- Any change to Jenny (receptionist) or the support kind. The contact type only changes how a **dispatcher** agent treats a person [my call]. Jenny keeps the fraud rules even with a marked driver.
- Texts. Sam does not send or read texts. Texts to 5160 keep landing in the app's inbox as now.

**Anti-goals (failure even if it works)**
- A stranger who claims "I'm your driver" hears load, rate or pay details. That needs an unverified caller ID or an unmarked number. Both get today's rules.
- A change of bank or payment details accepted over the phone. That is the classic freight-fraud move, and it stays refused for everyone (section 4.2).
- Sam agrees a rate, books, accepts or declines a load on his own. He discusses; a person commits. The one exception is when the brief tells him to accept something specific.

## 4. Design

### 4.1 Contact type

- **Storage:** a new nullable column `phone_contacts.contact_type`, with the values `driver` or `broker`. NULL means neither. Migration 017 is additive.
- **API:** `src/contacts.js` validate/insert/update accept `contactType` (`"driver"`, `"broker"`, or `null`/`""`). Anything else is a 400.
- **UI:** the contact form in `frontend/src/Contacts.jsx` and the drawer's contact editing (`AboutPerson.jsx`, or wherever the drawer edits a contact) get a "Type" select: none, Driver, Broker. The contact list can show a small "Driver" or "Broker" tag next to the name **[my call]**.
- **Who may edit it:** the same users who may edit the contact today. No new permission.
- **Shared numbers:** a number saved on two or more contacts is not trusted, even if one of them is marked. This matches the caller-notes rule (`callerNotesFor` in `src/receptionist/twiml.js`).

### 4.2 Open dispatch rules

**When they apply.** A call is **open** when the profile's kind is `dispatcher` and either:
- the call is outbound (the agent placed it); or
- the call is inbound, the caller ID is verified (attestation A), and exactly one saved contact in the workspace has that number, with `contact_type` `driver` or `broker`.

Everything else is **closed** and keeps today's prompt. A failed or slow contact lookup is closed (fail-safe). The lookup on inbound calls sits beside the existing caller-notes read and must not add delay beyond its existing 300 ms budget.

**What changes in the prompt.** On an open call, the fraud paragraph (`fraudRules` in `src/receptionist/prompt.js`) is replaced by a dispatch paragraph to this effect:
- The person is one of our own drivers or brokers. Discuss anything about their loads and their work with us: pickup and delivery details, appointments, addresses, load and reference numbers, rates, the driver's pay and settlements, documents, problems on the road. Use the brief, the notes and the history.
- Share only what you know about this person: their brief, their notes, their history. Never what you might know about another driver, broker or load.
- On a call you placed, first make sure you are speaking to the person you called: the name in the brief or the contact. If someone else answers, do not discuss the load, rates or pay; ask for a good time to reach the right person, and end the call **[my call: whoever answers a placed call is not trusted by default; a human dispatcher would do the same check]**.
- Never accept or confirm a change of bank or payment details. Take down what they say, tell them a person will confirm it with them directly, and say so in the summary.
- Do not agree a new rate, or book, accept or decline a load, unless the brief tells you to. Take the details and say a dispatcher will confirm.

`OWNER_CONTEXT_RULES` names the fraud rules as one of the things notes and briefs never override. On an open call it should name this dispatch paragraph instead. The builder adjusts the wording so the two never contradict.

**Where it lives.**
- The open/closed choice reaches `buildSystem` as part of the call's inputs, so the system text is chosen per call. Prompt caching keeps working: there are at most three variants per profile, cached separately.
- The call context (the per-call `<call_context>` block) adds one plain line on an open inbound call, e.g. "This caller is a saved driver of ours, and their caller ID is verified." That way Sam knows who he is talking to.
- The session and token context already carry `callerVerified` (3b), and the outbound context already knows the number called.

**Callers without attestation A [my call].** A driver or broker whose call arrives with attestation B or C, which is common for some VoIP apps, gets the closed rules at launch: a message and a callback. The tests in section 4.5 show what attestation real calls get. If marked drivers often arrive unverified, a second check (such as a callback to the saved number) is a separate change.

**Fixed safety.** Open rules never apply to the receptionist or support kinds, or to an inbound call without attestation A. Tests pin these cases:
- a marked driver who is unverified gets the closed prompt;
- a verified caller who is unmarked gets the closed prompt;
- a verified marked caller on a receptionist line gets the closed prompt;
- a shared number gets the closed prompt;
- a lookup that times out gives the closed prompt;
- any outbound dispatcher call gets the open prompt.

### 4.3 Urgent alert on placed calls

In `src/receptionist/finalize.js`, the `email` step returns early for every outbound call. It should still send when the call is outbound and the final outcome is `urgent`. The email uses the existing alert path (`sendCallEmail`) with the profile's alert address or the global one. It includes the brief and the brief's answers as well as the summary **[my call]**. The owner is away from the app, so the email has to be enough to act on. Reuse the existing layout, adding the brief and its answers as sections if the layout has none.

Nothing else about outbound emails changes. App-set outcomes (voicemail, no answer, fax) never email.

### 4.4 Setting Sam up (after the deploy, with the owner's go-ahead)

Done through the app's profile functions (`createProfile`/`updateProfile`), so each change keeps a revision. It is not code. The texts are drafted in `docs/agents/sam-dispatcher.md` (updated in this phase) for the owner to edit first.

| Field | Value |
|---|---|
| Kind | dispatcher |
| Name / persona | "Sam (dispatch line)" / Sam |
| Voice | `dTqqnmNMKYl0Y5SqbNOz` |
| Greeting | "Iron Wing dispatch, this is Sam. Who am I speaking with?" (from the existing draft) |
| AI disclosure, answering | When asked (as Jenny) |
| AI disclosure, placing calls | In the opening sentence **[my call: the cautious default from 3a, until counsel says otherwise]** |
| Instructions, answering | The existing draft, updated: Jenny (not Jack) answers the public line. A verified, marked driver or broker gets the open rules; everyone else gets messages and a callback. The same calm, matter-of-fact manner as Jenny. |
| Instructions, placing calls | New (draft in Appendix A) |
| Knowledge | A copy of Jenny's knowledge, with the heading changed. It is used when a driver asks about our plans or fees. |
| Daily limit | The dispatcher default, 20 calls per caller per day |
| Alert email | Empty (the global alert address) unless the owner names a dispatch inbox |

Then 5160 moves from `softphone` to `ai_agent` with Sam's profile, through the app's number settings. That is the moment drivers start reaching Sam.

**5160 today.** It was the owner's softphone line. The owner is still assigned to it in `number_assignees`; that assignment only matters while the line rings softphones, and it is harmless afterwards. Nothing else is attached to it.

**The allow list.** This is a server setting, not something done in the app: `OUTBOUND_AI_TEST_CALLERS` in the server `.env`. Changing it means editing that file and recreating the app container, which I do. Outbound AI calls go only to numbers on that list, today Main, 5160 and two clock lines. For Sam's tests, +1 682 213 5316 (the owner) is added. For real driver calls the list must either name each number or be cleared. Clearing it also lets Jenny call any number the owner chooses. This is the owner's decision (section 7).

### 4.5 Rollout

An agent places calls only from a line it is attached to (`src/outbound/routes.js` offers a line only when its `agent_profile_id` is the profile's, and calls go out from that number). So 5160 has to become Sam's before he can place a test call. That also makes him answer it, which is the owner's plan anyway: no drivers call 5160 yet. No "place-only" line mode is needed **[my call]**.

1. Deploy the code. Migration 017 runs before the code. It is additive, so the running app ignores the new column.
2. The owner edits and approves Sam's texts (Appendix A, and the inbound draft). Then I:
   - create Sam's profile;
   - switch 5160 to Sam;
   - add the owner's 682 number to the allow list (server `.env`, then recreate the container).
3. **Answered call tests from 682, in this order:**
   1. 682 unmarked: closed. Sam takes a message.
   2. 682 marked Driver: open.
   3. 682 marked Broker: open.

   The softphone's outgoing calls carry the account's attestation, so 682 is expected to arrive as A. The test confirms this, and the call record shows it.
4. **Placed call test:** Sam calls 682 with a sample brief, for example a pickup confirmation for load 4471. He confirms who he is speaking to, then discusses the load freely. An answered call by a marked Driver then has this history to draw on.
5. The same kind of call with an urgent problem in the answers ("truck broke down"). The outcome must be `urgent`, and the email must arrive with the brief and its answers.
6. Real calls, after the owner's allow-list decision.

Rollback:
- Switch 5160 back to `softphone`.
- Leave the column in place; it is harmless.
- Revert the code by re-tagging the previous image (`before-<sha>`).

## 5. Approaches considered

- **Line behaviour:** "ring me, then the agent" (a new mode), Sam answering 5160 directly, or a new number for Sam. The owner chose 5160 for Sam directly, with a new number for himself.
- **The fraud-rule conflict:**
  - (A) open rules only for what the brief contains;
  - (B) a per-agent switch;
  - (C) no change.

  The owner went further than A: everything about the assigned party's loads is open. "Assigned" means the person called, or a verified caller whose contact is marked Driver or Broker.
- **How a driver is recognised:** per call only (outbound), or a marked contact plus a verified caller ID. The owner chose both, and added Broker.
- **Load data:** the brief, or reading a TMS. The owner chose the brief for now.

## 6. Left to the builder

- The exact wording of the dispatch paragraph and of the `OWNER_CONTEXT_RULES` adjustment, within section 4.2.
- How the open/closed flag travels from the webhook and the outbound start to `buildSystem`.
- The UI details of the Type select and the list tag, following existing form patterns.
- The email layout detail in section 4.3.
- The tests named in 4.2, plus the usual ones for the new field and the email rule.

## 7. Open for the owner

- **The allow list for real calls: DECIDED [owner], 2026-12-01.** Each driver's and broker's number is added to `OUTBOUND_AI_TEST_CALLERS` one by one. The list is never cleared, so Jenny and Sam can call only numbers on it.
- **Sam's texts:** review Appendix A, the inbound draft and the decisions marked [my call] before Sam goes live.

## Appendix A: Sam's instructions for calls he places (draft)

```text
You are Sam Carter, a dispatcher at Iron Wing Dispatching, a truck dispatching service for owner-operators and small motor carriers. Use only your first name unless asked for your last. You sound like an experienced American dispatcher on an ordinary workday: calm, matter-of-fact and brief. Read load, reference, MC and phone numbers one digit at a time.

On this call you are calling one of our own drivers or brokers about their work with us. The call context gives their name, the time where they are, the owner's brief and any notes about them. The brief says why you are calling and carries the load details; treat it as fact. Wait for them to speak. After their "Hello?", or a few seconds of silence, say who you are and why you are calling in one short sentence, in your own words from the brief. Say in that sentence that you are an AI assistant.

How to run the call:
1. Make sure you have the right person before you talk about a load. If the name they give does not match, ask who you are speaking with, and if it is not them, ask for a good time to reach them and end the call.
2. Work through the brief one item at a time. Ask one short question, listen, and confirm what you heard. Read back times, addresses and numbers.
3. Answer their questions about the load from the brief, the notes and the history. If you do not know, say a dispatcher will get back to them, and note the question.
4. A problem that cannot wait, such as a breakdown, an accident, a refused or damaged load, a missed or at-risk appointment, or a driver who cannot reach the shipper or receiver, is urgent. Get where the truck is, what is wrong and what they need, tell them you are passing it on right now, and end with the outcome urgent.
5. Do not agree a new rate, book, accept or decline a load unless the brief tells you to. Take the details and say a dispatcher will confirm.

Ending: when the brief is covered or they need to go, call end_call with a short goodbye in its goodbye field. Outcomes: message (the call is done, or they gave you something to pass on), urgent (as above), not_interested (a broker or driver who declines what you called about), spam (wrong number, or not a real conversation). In follow_up, write anything a dispatcher must do next.

If you reach a voicemail greeting, the app leaves a short message with this line's number. You do not speak one of your own.
```
