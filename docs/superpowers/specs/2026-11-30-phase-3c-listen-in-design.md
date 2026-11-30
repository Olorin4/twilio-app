# Phase 3c: live view, listening in and spoken notes for every AI call

Status: draft for the owner's approval, 2026-11-30.
Builds on 3a (`2026-11-30-phase-3a-outbound-ai-calls-design.md`) and 3b (`2026-11-30-phase-3b-memory-design.md`, live since 2026-11-30).

## 1. Intent

The owner wants to check on the AI agents while they work, and to steer them without the other person knowing.

- **Listen in:** hear a running AI call, both voices, when the owner chooses to, partway through the call. Not every call, just the ones the owner picks. The other person never hears the owner.
- **Spoken notes:** as an alternative to typing, the owner holds a button and speaks a note to the agent. The agent gets it as text, exactly like a typed owner note. The other person never hears it.
- **Inbound calls too** (the owner's choice, option B): Jack on Main and Sam on 5160 *answer* calls. Since 3b, Jack answers returning prospects. Those are the calls the owner most wants to check on. Today the live view only exists for calls the owner starts from the drawer.

## 2. Goals, non-goals, anti-goals

**Goals**
1. A **Live now** list in the phone drawer shows every AI call running right now on lines the user can see, both directions, both agents.
2. Opening one shows the live view (transcript, owner notes, End call) that 3a built for outbound calls. It now also works for inbound calls.
3. A **Listen** button plays the call in the browser tab. Stop ends it. Listening costs money only while it runs.
4. A **hold-to-speak** mic button fills the note box with what the owner said. The owner checks it and presses Send.
5. The live view stays reachable while the owner is on their own softphone call (the gap found in the 3a test calls with 5160).

**Non-goals**
- Taking over the call, or talking to the other person (barge-in / whisper audio). The owner only listens and sends text notes.
- Recording calls or keeping the listened audio. Nothing of the audio is stored.
- Listening to the owner's own softphone calls, or to human-handled calls.
- Mobile apps. Desktop Chrome and Edge are the target.

**Anti-goals (a failure even if it works)**
- The other person hearing anything from the owner, or noticing the owner listening (clicks, delay changes, the agent saying it was told something).
- A misheard spoken note reaching the agent unseen.
- Listening that keeps billing after the owner closed the tab or the call ended.
- Anyone hearing a call on a line they cannot see.

## 3. Constraints

- The calls run on Twilio ConversationRelay (`<Connect><ConversationRelay>`), handled in one Node process (`src/receptionist/server.js`). The in-memory registry `src/outbound/live.js` links a running session to the browser API. One process, so in-memory is fine.
- Verified by live test on 2026-11-30 (memory: listen-in fork):
  - A Media Stream started mid-call with `POST /Calls/{sid}/Streams` works while the call is in ConversationRelay. It starts about 1.5 s after the request.
  - With `track=both_tracks`, the inbound track is the other person and the outbound track is the agent's ElevenLabs voice. Both are 8 kHz µ-law, in separate `media` events per track, so they must be mixed.
  - It costs $0.0044 a minute, billed only while the stream runs.
- Twilio signs the WebSocket upgrade it opens to us with `X-Twilio-Signature`, like the ConversationRelay one (`validateSignature` in `server.js`).
- The browser app uses HTTP Basic auth and sends `X-Workspace-Id` on every `apiFetch`. A browser WebSocket cannot set those headers.
- Production sits behind Cloudflare at `twilio.iron-wing-dispatching.com`, which passes WebSockets (the ConversationRelay socket already uses it).
- The system Node 26 breaks the `twilio` package. Use Node 22.
- Only text reaches the agent. `session.ownerNote(text)` wraps it in `<owner_note>` and the prompt rules already rank it above history. Today `ownerNote` and `endByOwner` return early unless the call is outbound.

## 4. Approaches considered

**Audio path (the owner chose "browser tab")**
- **Chosen: fork to our server, relay to the browser tab.** Listen starts a REST Media Stream to a new signed WebSocket on our server. The server mixes the two tracks and forwards them to the owner's tab over a second WebSocket, and the tab plays them. Cheapest ($0.0044/min). The softphone stays free, and it was verified by test.
- *Through the softphone:* the server rings the owner's softphone and pipes the forked audio into that call with a bidirectional stream. It uses the headset settings, but costs a client leg per minute and fails while the owner is on another call. Rejected.
- *Conference with a muted listener:* a ConversationRelay call cannot be moved into a conference mid-call. Ruled out.

**Speech to text for spoken notes (the owner chose "browser speech")**
- **Chosen: the browser's Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`). Free, instant, no new vendor. Works in Chrome and Edge, where Google transcribes.
- *A paid speech service (Whisper or Deepgram):* any browser, better with names, but a new account, key and per-minute cost, plus 1–2 s delay. Rejected for now. The note box design lets it replace the browser engine later without UI changes.

## 5. Design

### 5.1 Inbound calls join the live registry
- Every AI session registers in `live` and publishes its transcript, whatever its direction. Today only outbound sessions do (`server.js` `startSession`).
- Beside the session, `live` keeps what the list needs: the call SID, workspace, direction, agent profile name, the line (`to_number` for inbound, `line_number` for outbound), the other person's number and the start time.
- `live` gains a way to list the running calls and keeps emitting `change`.
- **The list reads only the in-memory registry (my call).** It shows connected calls only: an outbound call that is still ringing is not listed, since the dial card already shows it. After a server restart every relay socket is gone too, so there is nothing to reconcile with the database.
- `session.ownerNote` and `session.endByOwner` work for inbound calls too:
  - A note on an inbound call is handled the same way as on an outbound one.
  - End call on an inbound call speaks the profile's wrap-up line, then hangs up.
- **My call on the outcome:** an inbound call the owner ends gets the outcome the session already gives a caller who went quiet. That is the profile's own outcome (lead, message or support request) if they spoke, otherwise `abandoned`. It is a real contact, not a missed lead.
- Inbound and outbound calls share the table `receptionist_calls`. The `owner_notes` column (migration 015) is on every row, so notes on inbound calls are saved with `store.addOwnerNote` like outbound ones. No migration is needed.
- **My call:** inbound notes show wherever outbound owner notes already show. They go nowhere new (no CRM or outreach).

### 5.2 Who can see and listen
- A call is visible to a user when its line is visible to them under the existing line rules (`lineScope` / `canSee` in `src/visibility.js`). The line is `to_number` for inbound calls and `line_number` for outbound ones.
  - Owners see all lines except hidden ones; members see their visible lines.
  - **My call:** this matches who can already read the transcript after the call.
- The same rule gates the Live now list, the live view, notes and End call. Today's outbound-only `ownedCall` check (workspace match) is extended or replaced. An outbound call the user started stays visible to them.
- **Listen is for owners only (the owner's decision).** Members see the list, the transcript and notes for their lines, but get no Listen button, and the listen route answers 403.

### 5.3 The Live now list
- A compact strip at the top of the phone drawer, shown only while at least one visible AI call is running. It updates live over the existing SSE pattern, with one new list stream.
- One row per call: a direction arrow, the agent name, the person (contact name or number), the line, and the time running. Clicking a row opens the live view.
- The live view (`AiCallLive`) opens for any listed call, inbound or outbound. It is no longer only the panel that follows "AI calls" in the dial card.
- **The live view sits beside the softphone, not instead of it.** When the owner's own softphone rings or a call is active, the open live view stays visible: a separate card below the active-call panel. This fixes the 3a gap.

Sketch:

```
┌ Phone ─────────────────────────────────────┐
│ ● Live now                                 │
│   ↙ Jack · Francisco eTransit · Main  2:14 │
│   ↗ Sam  · +1 817 555 0100 · 5160     0:40 │
├────────────────────────────────────────────┤
│ [ active softphone call, if any ]          │
├────────────────────────────────────────────┤
│ Jack, answering Francisco eTransit   2:14  │
│ [🔊 Listen]                    [End call]  │
│ transcript …                               │
│ ┌ Note to Jack ──────────────────┐ [🎤]    │
│ └────────────────────────────────┘ [Send]  │
└────────────────────────────────────────────┘
```

### 5.4 Listening
**Start**
1. The owner presses Listen. `POST /ai-calls/:callSid/listen` checks visibility (5.2) and that the call is live.
2. If no listen fork is running for that call, the server starts one: `calls(sid).streams.create` with `track: "both_tracks"`, a name tied to the call, and a URL on a new WebSocket path (e.g. `/listen/ws`, with the connection-scoped form like the receptionist path). It passes a single-use secret as a stream parameter.
3. The response returns a single-use **listen ticket**: random, valid about 30 s, and bound to the user, workspace and call SID.

**Two WebSockets**
- **Twilio side:** the server checks Twilio's signature on the upgrade (same approach as `validateSignature`) and the single-use secret in the `start` message, and refuses anything else.
- **Browser side:** the tab opens `wss://…/ai-calls/listen?ticket=…`. The server consumes the ticket. If it is missing, expired or already used, the socket is closed with a policy error. No Basic auth or workspace header is needed on the socket.

**Mixing and playback**
- The server buffers each track's 20 ms µ-law frames and, on a steady 20 ms clock, mixes one frame from each, using silence for a missing frame. Mixing is a clipped sum after µ-law decode.
- It sends 16-bit PCM at 8 kHz (or µ-law, the builder's call) to every browser listener of that call.
- The tab plays it through an AudioWorklet with a small jitter buffer.
- Target: under about 1 s from speech to the owner's ear, with delay that does not grow over a long call. Late frames are dropped rather than queued.

**One fork per call, shared**
- Two people listening to the same call share one fork.
- The fork is stopped through REST (`streams(name).update({status: "stopped"})`) when the last listener leaves: Stop, closing the tab, or the socket dropping. It also stops when the call ends.
- If stopping fails, the fork still ends with the call. A listener socket that disconnects without a close is detected within about 30 s (ping), so billing stops within a minute.

**What the other person hears**
- Nothing changes for them. The fork is receive-only. The browser socket accepts no audio from the tab.

**Failure**
- If the fork cannot start (Twilio error, the call just ended), the tab shows "Couldn't start listening" and the live view keeps working.
- A broken listen never affects the call or the agent.

### 5.5 Spoken notes
- A mic button beside the note box, shown only where `SpeechRecognition` or `webkitSpeechRecognition` exists. Elsewhere there is no button and typing still works.
- **Hold to speak:** press and hold, with mouse or touch. There is no keyboard shortcut (my call): a global Space key would clash with the dial pad. Interim words show in the note box as they come. Releasing stops recognition and leaves the final text in the box, appended to anything already typed.
- **Nothing sends by itself.** The owner reads the text, edits if needed, and presses Send (or Enter). This is the anti-goal guard against misheard notes.
- While the mic is held, listening playback is muted, so the recognizer does not transcribe the call itself. It resumes on release.
- The language is `en-US`.
- If the browser refuses the microphone, the button shows a short error and stays usable for another try.

### 5.6 What callers are told (the owner's decision: "truthful if asked")
- The greetings do not change.
- Both honesty sentences in `src/receptionist/prompt.js` change: the inbound "If anyone asks whether the call is recorded…" and the outbound "If they ask whether the call is recorded…".
- If asked whether the call is recorded or monitored, the agent says truthfully that it is transcribed and that someone from the company may listen, so the business can follow up.
- The prompt tests pin the new wording.

### 5.7 Cost and limits
- Listening: $0.0044 per minute of fork, only while someone listens. Speech recognition: free.
- Twilio allows up to 4 streams per call; listening uses one.
- Nothing new is stored except owner notes on inbound calls, which already have a column.

## 6. What is left to the builder
- Module layout: for example `src/listen/` for the fork, the ticket and mixing, and a frontend `useListen` hook or `ListenButton` component.
- Wire format to the browser (PCM16 or µ-law), and jitter buffer size within the latency target.
- The exact list endpoint shape and how the drawer subscribes.
- The outcome recorded when the owner ends an inbound call (it must not become a missed lead).
- Tests:
  - Unit tests for mixing, tickets, visibility and fork start/stop counting.
  - A real test call to verify audio quality and latency before merge, the same way 3a was tested with 5160 → Main.

## 7. Rollout
- No database migration expected. If one turns out to be needed, it runs before deploy, as in 3b.
- **Switch:** `LISTEN_ENABLED` (my call). While it is off, the Listen and mic buttons are hidden and the listen route answers 404.
  - It is read from the environment like `MEMORY_ENABLED`. Turning it off means editing the server `.env` and recreating the `app` service, with no rebuild.
  - It defaults to off in `.env.example`, and is set on in production after the test call.
  - The Live now list, and notes and End call on inbound calls, are not behind the switch.
- **Cloudflare idle timeout:** not a concern. While someone listens, the server sends a mixed frame every 20 ms, silence included.
