# Phase 3c: Live View, Listening In and Spoken Notes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every running AI call, inbound or outbound, shows up in a "Live now" list in the phone drawer. Opening one shows its live view (transcript, notes, End call). Owners can listen to it in the browser tab, and anyone viewing can speak a note instead of typing it.

**Architecture:**
- **Registry:** every ConversationRelay session registers in the in-memory registry `src/outbound/live.js`, along with list metadata. The `/ai-calls` browser API is opened to the live calls on lines the user can see.
- **Listening:**
  1. The browser socket connects with a single-use ticket.
  2. The first listener on a call starts a Twilio REST Media Stream fork to a signed WebSocket on our server.
  3. The server mixes the two µ-law tracks into 16-bit PCM at 8 kHz and sends it to every listener socket.
  4. The fork stops when the last listener leaves or the call ends.
- **Spoken notes:** the browser Web Speech API fills the note box; nothing is sent until the owner presses Send.

**Tech Stack:** Node 22, Express, `ws`, `twilio` 5.x, PostgreSQL (no migration), React and Vite frontend, Jest.

**Spec:** `docs/superpowers/specs/2026-11-30-phase-3c-listen-in-design.md`

## Global Constraints

**Environment and tests**
- Run every node, npm and npx command with `PATH=$HOME/.nvm/versions/node/v22.20.0/bin:$PATH`. The system Node 26 crashes the `twilio` package.
- pg tests use `TEST_DB_URL` (the twilio-app-test-pg container on :55433); never `DB_URL`.
- No database migration.

**Visibility and access**
- A call is visible when `canSee(await lineScope(req.user, req.workspace.id), line)` holds. The line is `to_number` for inbound rows and `line_number` for outbound rows (`src/visibility.js`).
- **Listen is for owners only.** Members get no Listen button, and the listen route answers 403.
- `LISTEN_ENABLED` (`env.LISTEN_ENABLED === "true"`, read in `getConfig()` beside `memoryEnabled`) gates Listen and the mic button. While it is off, the listen route answers 404. It defaults to off in `.env.example`.
- The Live now list, and notes and End call on inbound calls, are **not** behind the switch.

**Listening**
- Fork: `track: "both_tracks"`. The inbound track is the other person; the outbound track is the agent. Both are 8 kHz µ-law in 20 ms frames (160 bytes).
- Audio target: under about 1 s from speech to the ear, with delay that never grows. Late frames are dropped, not queued. A mixed frame goes out every 20 ms, silence included, while anyone listens.
- The browser socket accepts no audio from the tab.
- A broken listen must never affect the call or the agent.

**Spoken notes**
- Nothing sends by itself. Hold to speak, with mouse or touch only (no keyboard shortcut). Interim words show in the box. The final text is appended to anything already typed.
- Recognition language: `en-US`.
- Listening playback is muted while the mic is held.

**Prompt wording (exact)**
- Inbound honesty sentence: `If anyone asks whether the call is recorded or monitored, say truthfully that it is transcribed so ${who.the} can follow up, and that someone from the company may listen in.`
- Outbound honesty sentence: `If they ask whether the call is recorded or monitored, say truthfully that it is transcribed so ${companyName} can follow up, and that someone from ${companyName} may listen in.`
- The greetings do not change.

**Calls and lists**
- End call on an inbound call speaks `lines.wrapUp`. The outcome is `spokeOutcome` if the caller spoke, otherwise `abandoned`. It is never recorded as a missed lead.
- The Live now list reads only the in-memory registry and shows connected calls only (a ringing outbound call is not listed).

## Review Focus

1. **The owner closes the tab, or the network drops mid-listen.** The fork must stop within a minute (the ping finds the dead socket within about 30 s), or Twilio keeps billing. Tested in Task 5 (`forks`: a dead listener is removed on missed pong, and the last removal stops the stream).
2. **The call ends while someone is listening.** Listener sockets close with "call ended", the fork is forgotten, and a stop request on the finished call is not treated as an error. Tested in Task 5.
3. **Two owners listen to the same call, then one leaves.** There is one fork; it keeps running until the second leaves. Tested in Task 5.
4. **A note or End call on an inbound call that is still in its greeting** (the session has no history yet). The note waits for the first turn; End call ends the call as `abandoned`, with no crash. Tested in Task 2.
5. **A member opens an inbound call on a line they cannot see, by guessing the call SID.** The answer is 404, the same as an unknown call, and the call stays out of the list. Tested in Task 3.

---

### Task 1: Every AI session joins the live registry

**Files:**
- Modify: `src/outbound/live.js` (register metadata, `list`)
- Modify: `src/receptionist/server.js:149-236` (register and publish for both directions)
- Modify: `src/receptionist/twiml.js:130-137` (inbound context gains `lineNumber: body.To`)
- Test: `tests/outbound/live.test.js`, `tests/receptionist/server.test.js`, `tests/receptionist/twiml.test.js`

**Interfaces:**
- Produces:
  - `live.register(callSid, controls, meta?)`, where `meta = { workspaceId, direction: "inbound"|"outbound", personaName, line, other, startedAt: ISO string }`.
  - `live.list(workspaceId) -> Array<{ callSid, ...meta }>` returns the registered calls of that workspace, newest first.
  - The `change` event is unchanged; `unregister` removes the call from `list`.
- Inbound context: `{ callSid, workspaceId, connectionId, from, agentProfileId, lineNumber }`. Outbound context already has `lineNumber` and `personNumber`.

- [ ] **Step 1: Write the failing tests**
  - `live.test.js`:
    - `list returns registered calls of the workspace only, newest first`: register two calls in workspace W, with startedAt 10:00 and 10:05, and one in workspace X. Expect `list(W)` to give the two sids in the order [10:05, 10:00], each carrying `direction`, `line`, `other` and `personaName`.
    - `unregister removes a call from list`.
    - `register without meta stays out of list but get() works` (backward compatible).
  - `server.test.js`:
    - `an inbound session registers with its metadata and unregisters when finished`.
    - `an inbound session publishes its transcript`. After a prompt message, `live.readTranscript(sid)` is non-empty.
    - The meta for inbound is `{ direction: "inbound", line: context.lineNumber, other: context.from, personaName: profile.personaName }`. For outbound it is `line: context.lineNumber, other: context.personNumber`.
  - `twiml.test.js`: the minted token context includes `lineNumber: "+18176235160"` when `To` is that number.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/outbound/live.test.js tests/receptionist/server.test.js tests/receptionist/twiml.test.js`
  Expected: the new tests FAIL.

- [ ] **Step 3: Implement**
  - `live.js`: a `metaBySid` Map, set in `register` when `meta` is given and deleted in `unregister`. `list` filters by `workspaceId` and sorts by `startedAt` descending.
  - `server.js`: drop the `outbound ?` guards on `onTranscript`, `live.register` and `live.unregister`. Pass the meta, with `startedAt: new Date().toISOString()` at session start.
  - `twiml.js`: add `lineNumber`. The `startCall` argument keeps `callerVerified` as is.

- [ ] **Step 4: Run them and see them pass**
  Run: the same command, then the full suite with `npx jest`. Expected: all PASS.

- [ ] **Step 5: Commit**
  `git commit -m "Live: every AI call registers, with what the Live now list shows"`

### Task 2: Owner notes and End call on inbound calls; honest answer about listening

**Files:**
- Modify: `src/receptionist/session.js:720-755` (`ownerNote`, `endByOwner`)
- Modify: `src/receptionist/prompt.js:46` and the outbound preamble (honesty sentences)
- Test: create `tests/receptionist/sessionOwnerInbound.test.js`; modify `tests/receptionist/prompt.test.js` and `tests/receptionist/promptOutbound.test.js`

**Interfaces:**
- Produces: `session.ownerNote(text)` and `session.endByOwner()`, working for both directions. Signatures unchanged.

- [ ] **Step 1: Write the failing tests** (use the session test helpers from `sessionOutbound.test.js`)
  - `an owner note on an inbound call reaches the next model turn`: the caller speaks, then `ownerNote("Offer Tuesday")`. The next `runTurn` history contains `<owner_note>\nOffer Tuesday\n</owner_note>`.
  - `an owner note while an inbound caller is silent takes a turn of its own`: after the agent's turn ends and no prompt arrives, `ownerNote` triggers a `runTurn` whose input includes the NOTE_ARRIVED text.
  - `End call on an inbound call after the caller spoke speaks the wrap-up and records the profile's outcome`: the result outcome is `outcomesFor("receptionist","inbound")[0]`, and the spoken text is `lines.wrapUp`.
  - `End call on an inbound call still in its greeting ends as abandoned`: no history yet. `endByOwner()` finishes with outcome `abandoned` and does not throw.
  - `prompt.test.js`: the inbound system text contains `may listen in` and `recorded or monitored`. `promptOutbound.test.js`: the outbound text contains `someone from Iron Wing Dispatching may listen in` (use the test's company name).

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/receptionist/sessionOwnerInbound.test.js tests/receptionist/prompt.test.js tests/receptionist/promptOutbound.test.js`
  Expected: FAIL.

- [ ] **Step 3: Implement**
  - Remove the `!outbound ||` guard from both functions, and update their comments (no longer "during an outbound call").
  - Replace the two honesty sentences with the exact wording from Global Constraints.

- [ ] **Step 4: Run them and see them pass**
  Run: the same command, then `npx jest`. Expected: all PASS. Fix any existing test that asserted the old sentence by updating it to the new wording.

- [ ] **Step 5: Commit**
  `git commit -m "Session: owner notes and End call on inbound AI calls; truthful about listening in"`

### Task 3: Browser API — live list and access by line visibility

**Files:**
- Modify: `src/outbound/routes.js` (access rules, `GET /live`, `GET /live/events`, inbound rows)
- Modify: `src/receptionist/store.js` (add `getAiCall`)
- Test: `tests/outbound/routes.test.js`

**Interfaces:**
- Consumes: `live.list(workspaceId)` (Task 1); `lineScope` and `canSee` from `src/visibility.js`.
- Produces:
  - `store.getAiCall(callSid) -> row|null`: `SELECT * FROM receptionist_calls WHERE call_sid = $1`, any direction.
  - `GET /ai-calls/live` returns `[{ callSid, direction, personaName, line, other, personName|null, startedAt }]`: the live calls of `req.workspace` that the user can see.
  - `GET /ai-calls/live/events` is SSE, using the same framing and heartbeat as `/:callSid/events`. It sends the list on every `live` `change`, and at least every 5 s.
  - `GET /:callSid` and `GET /:callSid/events` gain `direction`, `canListen` and `listenEnabled` in the snapshot. `canListen` is `req.user.role === "owner" && getConfig().listenEnabled`. `listenEnabled` is the switch alone, so the mic button can follow it.
  - `ownedCall(req)` is renamed `visibleCall(req)`. It loads with `getAiCall` and requires `row.workspace_id === req.workspace.id` and `canSee(scope, line)`, where line is `direction === "outbound" ? row.line_number : row.to_number`. An outbound row whose `line_number` is null stays visible to owners: those are pre-3b rows, the same rule as today.
  - `requireOwner` moves from `router.use` to the routes that place calls: `/agents`, `/window`, `/open` and `POST /`. The live routes (`/live`, `/live/events`, `/:callSid`, `/:callSid/events`, `/:callSid/notes`, `/:callSid/end`) are open to members, under visibility.
  - Routes must be declared before `/:callSid` so `live` is not read as a call SID (the `callSidPattern` check also rejects it).

- [ ] **Step 1: Write the failing tests**
  - `GET /live lists an inbound and an outbound call the owner can see, newest first`.
  - `GET /live hides a call on a line hidden from the owner`.
  - `a member sees only calls on lines visible to them` (stub `lineScope` / the SCOPE query).
  - `GET /:callSid of an inbound call on an invisible line is 404 for a member` (Review Focus 5).
  - `POST /:callSid/notes on an inbound live call calls controls.ownerNote and store.addOwnerNote`.
  - `POST /:callSid/end on an inbound live call calls controls.endByOwner`.
  - `members cannot POST / (place a call): 403`.
  - The snapshot has `canListen: false` for a member, and `true` for an owner with `LISTEN_ENABLED=true`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/outbound/routes.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement as specified in Interfaces.** `personName` comes from `store.findContact(workspaceId, other)`, as the snapshot already does.

- [ ] **Step 4: Run them and see them pass**
  Run: `npx jest tests/outbound/routes.test.js`, then `npx jest`. Expected: PASS.

- [ ] **Step 5: Commit**
  `git commit -m "AI calls API: live list and access by line visibility, inbound calls included"`

### Task 4: Mixer and tickets (pure modules)

**Files:**
- Create: `src/listen/mixer.js`, `src/listen/tickets.js`
- Test: `tests/listen/mixer.test.js`, `tests/listen/tickets.test.js`

**Interfaces:**
- **Mixer** (`mixer.js`):
  - `muLawToPcm(byte: number) -> number` uses standard G.711 µ-law decoding: `0xFF -> 0`, `0x00 -> -32124`, `0x80 -> 32124`.
  - `mixFrame(a: Buffer|null, b: Buffer|null) -> Buffer` takes two 160-byte µ-law frames (null means silence) and returns 320 bytes of PCM16LE. Each sample is the clipped sum, clamped to [-32768, 32767].
  - `createMixer({ onFrame(pcm: Buffer) })` returns `{ push(track: "inbound"|"outbound", payload: Buffer), tick(), size(track) }`.
    - `push` splits a payload into 160-byte frames and queues them per track.
    - Each queue keeps at most `MAX_QUEUE_FRAMES = 10` frames (200 ms) and drops the oldest beyond that.
    - `tick()` pops one frame per track and calls `onFrame(mixFrame(a, b))`.
- **Tickets** (`tickets.js`):
  - `createTickets({ ttlMs = 30_000, now = Date.now })` returns `{ issue(payload) -> string, consume(ticket) -> payload|null }`.
  - A ticket is 32 random bytes in hex. It is single use, and expired tickets are pruned on `issue`.

- [ ] **Step 1: Write the failing tests**
  - `muLawToPcm decodes 0xFF, 0x00 and 0x80` to the values above.
  - `mixFrame of a frame and null equals the decoded frame`.
  - `mixFrame clamps a loud sum`: two frames of 0x80 give 32767 for every sample.
  - `mixFrame(null, null) is 320 zero bytes`.
  - `mixer keeps at most 10 frames per track`: push 15 frames to inbound; `size("inbound") === 10`, and the oldest were dropped (the first tick mixes the 6th frame).
  - `mixer splits a 320-byte payload into two frames`.
  - `tick with empty queues still emits a silent frame`.
  - `a ticket is consumed once`: the second `consume` returns null.
  - `a ticket expires after ttlMs` (injected `now`).
  - `an unknown ticket returns null`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/listen`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement as specified.**

- [ ] **Step 4: Run them and see them pass**
  Run: `npx jest tests/listen`. Expected: PASS.

- [ ] **Step 5: Commit**
  `git commit -m "Listen: µ-law mixer and single-use tickets"`

### Task 5: Listen server — fork lifecycle, both sockets, the listen route

**Files:**
- Create: `src/listen/forks.js` (lifecycle, no I/O of its own), `src/listen/server.js` (the two WebSocket endpoints)
- Modify: `src/outbound/routes.js` (add `POST /:callSid/listen`)
- Modify: `src/receptionist/config.js` (`listenEnabled`)
- Modify: `src/receptionist/server.js:337-339` (a `passThrough` dependency, so the listen paths are not destroyed)
- Modify: `index.js:40` (attach listen, then receptionist with `passThrough: listen.claims`)
- Modify: `.env.example` (`LISTEN_ENABLED=false`, with a one-line comment), `README.md` (a "Listening in" section: what it does, cost, switch, owners only)
- Test: `tests/listen/forks.test.js`, `tests/listen/server.test.js`, `tests/outbound/routes.test.js`, `tests/receptionist/server.test.js`

**Interfaces:**
- **`forks.js`:** `createForks({ startStream(callSid) -> Promise<{ name }>, stopStream(callSid, name) -> Promise, setInterval?, clearInterval? })` returns:
  - `addListener(callSid, socket)`: the first listener on a call starts the stream (once, even when two listeners arrive together).
  - `removeListener(callSid, socket)`: the last removal calls `stopStream` and forgets the call. A failing `stopStream` is logged with a fixed line and swallowed.
  - `twilioConnected(callSid, ws)`: wires `media` messages into a `createMixer` whose `onFrame` sends the PCM to every OPEN listener socket. A 20 ms interval calls `tick()` while the call has listeners.
  - `callEnded(callSid)`: closes every listener with code 1000 and reason `"call ended"`, clears the interval and forgets the call, without calling `stopStream`.
  - `listeners(callSid) -> number`.
  - Liveness: every 15 s, ping each listener; a listener that missed the previous pong is terminated and removed.
- **`server.js`:** `attach(httpServer, deps)` returns `{ claims(path) -> boolean }`. It handles `upgrade` for:
  - **Twilio:** `/listen/ws` and `/webhooks/<uuid>/listen/ws`.
    - The upgrade is checked with `validateSignature(req, connectionId)` from `src/receptionist/server.js` (exported already). If it fails, the answer is 403.
    - The first `start` message must carry `start.customParameters.secret`, consumed from the fork-secret tickets, with a payload `callSid` equal to `start.callSid`. Otherwise the socket closes with 1008.
  - **Browser:** `/ai-calls/listen?ticket=…`.
    - The ticket is consumed from the listen tickets. If it is missing, expired or used, the answer is 401 on upgrade.
    - If an `Origin` header is present and its host differs from the `Host` header, the answer is 403.
    - Incoming messages from the browser are ignored.
  - **Lifecycle:** it subscribes to `live.events.on("change", sid => { if (!live.get(sid)) forks.callEnded(sid) })`.
- **`startStream(callSid)`:**
  - Loads the row with `store.getAiCall`, and the provider as the `/:callSid/end` route does (`getProvider` with `store.numberOfConnection`).
  - Issues a fork secret.
  - Calls `client.calls(callSid).streams.create({ url, track: "both_tracks", name: "listen-" + callSid, "parameter1.name": "secret", "parameter1.value": secret })`. Use the Node SDK's own parameter key names for stream parameters; check them in `node_modules/twilio`.
  - The URL is `${TWILIO_WEBHOOK_BASE_URL as wss}/webhooks/${connectionId}/listen/ws`, or `/listen/ws` when there is no connection.
- **`stopStream`:** `client.calls(callSid).streams(name).update({ status: "stopped" })`.
- **Route `POST /ai-calls/:callSid/listen`:**
  - `404` while `!getConfig().listenEnabled`.
  - `403` for a non-owner.
  - `404` if `visibleCall` fails.
  - `409 { error: "The call isn't live." }` without `live.get`.
  - Otherwise `200 { ticket }`, with the payload `{ userId, workspaceId, callSid }`.
  - The fork starts when the browser socket connects (first listener), not on this POST. **Ruling:** this keeps a ticket that is never used from starting a billed fork.
- **`receptionist/server.js`:** `attach(httpServer, { passThrough })`. On a path the WS_PATH does not match, `if (passThrough?.(path)) return;` before `socket.destroy()`.

- [ ] **Step 1: Write the failing tests**
  - `forks.test.js` (fake sockets with `readyState`, `send`, `close`, `ping`, `terminate` and `on`; fake intervals):
    - `two listeners share one stream; it stops only when the second leaves` (Review Focus 3).
    - `a listener that misses a pong is removed, and the last removal stops the stream` (Review Focus 1).
    - `callEnded closes listeners with 1000 "call ended" and does not call stopStream` (Review Focus 2).
    - `a failing stopStream does not throw`.
    - `media frames from both tracks reach listeners as 320-byte PCM frames on tick`.
    - `addListener twice at once calls startStream once`.
    - `a failing startStream closes the listeners with 1011 "couldn't start listening"`.
  - `server.test.js` (a real `http.Server` on port 0 and real `ws` clients, as `tests/receptionist/server.test.js` does):
    - `a browser socket without a valid ticket is refused with 401`.
    - `a used ticket is refused the second time`.
    - `a Twilio socket with a bad signature is refused with 403`.
    - `a Twilio start without the right secret is closed with 1008`.
    - `claims() is true for the three paths and false for /receptionist/ws`.
  - `routes.test.js`:
    - `POST /:callSid/listen is 404 while LISTEN_ENABLED is off`.
    - `it is 403 for a member`.
    - `it is 409 for a call that is not live`.
    - `it returns a ticket for an owner on a live visible call`.
  - `receptionist/server.test.js`: `a passThrough path is left for another handler` (the socket is not destroyed).

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/listen tests/outbound/routes.test.js tests/receptionist/server.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement as specified.** Every socket handler catches its own errors: an uncaught exception would take down every call (see the comment in `receptionist/server.js`).

- [ ] **Step 4: Run them and see them pass**
  Run: the same command, then `npx jest`, `npm run lint` (no new problems beyond the 13 existing) and `npm run build`. Expected: PASS.

- [ ] **Step 5: Commit**
  `git commit -m "Listen: on-demand Twilio fork mixed and relayed to owners' browsers"`

### Task 6: Drawer — Live now list and the live view for any call

**Files:**
- Create: `frontend/src/LiveNow.jsx`, `frontend/src/liveCalls.mjs`
- Modify: `frontend/src/AiCallLive.jsx` (direction-aware header; no brief block for inbound; uses `useAiCall` as today)
- Modify: `frontend/src/main.jsx` (render `LiveNow` for every signed-in user with a workspace; selecting a row sets `aiCall`; the live view renders as its own card below the softphone `call-panel`, whatever the softphone state)
- Test: `tests/liveCalls.test.js` (same vm-loading pattern as `tests/aiCall.test.js`)

**Interfaces:**
- Consumes: `GET /ai-calls/live` and `/live/events` (Task 3), plus `readEvents` from `./CallAssist`.
- **`liveCalls.mjs`:**
  - `liveRowLabel(call) -> { arrow: "↙"|"↗", agent, person, line }`. `person` is `personName || other`. `line` is the line number formatted with the app's existing phone formatter if one is in `frontend/src`, otherwise raw.
  - `elapsed(startedAt, now) -> "m:ss"`; reuse `clock` from `aiCall.mjs`.
- **`LiveNow({ workspaceId, onOpen(call) })`:**
  - Renders nothing when the list is empty.
  - Otherwise it renders a strip titled "Live now", with one button per call.
  - `onOpen` gets `{ workspaceId, callSid, personaName, brief: "", to: call.other, direction }`.
- **`main.jsx`:** selecting a call while another `aiCall` is open replaces it.
  - The live view is no longer hidden by an incoming or active softphone call; this is the 3a gap. Find what hides it today in `main.jsx` and remove that condition.
  - The DialCard rule `(!aiCall || running)` stays.
- **`AiCallLive`:** the header reads "{personaName}, answering {person}" for inbound and "{personaName} calling {person}" for outbound.

- [ ] **Step 1: Write the failing tests**
  - `liveRowLabel uses ↙ for inbound and ↗ for outbound`.
  - `liveRowLabel falls back to the number when there is no name`.
  - `elapsed gives 2:14 for 134 s`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/liveCalls.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the module and the components. Styling follows the existing drawer cards in `frontend/src/*.css`, with the `live-dot` reused for the strip title.

- [ ] **Step 4: Verify**
  Run: `npx jest tests/liveCalls.test.js`, `npm run build` and `npm run lint`. Expected: PASS, build OK, no new lint problems.

- [ ] **Step 5: Commit**
  `git commit -m "Drawer: Live now list; the live view opens for any AI call and stays beside the softphone"`

### Task 7: Drawer — Listen button and playback

**Files:**
- Create: `frontend/src/useListen.js`, `frontend/public/listen-worklet.js`, `frontend/src/listenAudio.mjs`
- Modify: `frontend/src/AiCallLive.jsx` (Listen/Stop button when `data.canListen && status === "live"`)
- Test: `tests/listenAudio.test.js`

**Interfaces:**
- **`listenAudio.mjs`:** `pcm16ToFloat(buffer: ArrayBuffer) -> Float32Array` (sample / 32768).
- **`useListen(workspaceId, callSid)`** returns `{ state: "off"|"starting"|"on"|"error", start(), stop(), setMuted(bool) }`.
  - `start()`:
    1. POSTs `/ai-calls/${callSid}/listen` and receives the ticket.
    2. Creates `new AudioContext({ sampleRate: 8000 })` inside the click handler (autoplay rule).
    3. Loads `/listen-worklet.js`.
    4. Opens `new WebSocket(\`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ai-calls/listen?ticket=${ticket}\`)` with `binaryType = "arraybuffer"`.
    5. Posts each frame as Float32 to the worklet port.
  - `stop()` and unmount close the socket and the AudioContext.
  - A close with reason `"call ended"` sets the state to "off"; any other close while on, or a failed POST, sets "error". The error state shows "Couldn't start listening."
  - `setMuted` sets a GainNode to 0 or 1.
- **`listen-worklet.js`:** an AudioWorkletProcessor with a ring buffer.
  - It starts playing once 100 ms (800 samples) are buffered.
  - When more than 400 ms (3200 samples) are buffered, it drops the oldest down to 100 ms.
  - On underrun it outputs silence.

- [ ] **Step 1: Write the failing test**
  `pcm16ToFloat maps 32767 to about 1, -32768 to -1 and 0 to 0`.

- [ ] **Step 2: Run it and see it fail**
  Run: `npx jest tests/listenAudio.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** as specified. The button uses `lucide-react` icons (`Headphones` for Listen, `Square` for Stop).

- [ ] **Step 4: Verify**
  Run: `npx jest tests/listenAudio.test.js`, `npm run build` and `npm run lint`. Expected: PASS. Then check that `dist` contains `listen-worklet.js` at its root.

- [ ] **Step 5: Commit**
  `git commit -m "Drawer: Listen plays a live AI call in the browser"`

### Task 8: Drawer — spoken notes

**Files:**
- Create: `frontend/src/useSpeechNote.js`, `frontend/src/speechNote.mjs`
- Modify: `frontend/src/AiCallLive.jsx` (a mic button beside the note box when `data.listenEnabled` and recognition is supported; hold to speak; it calls `listen.setMuted(true/false)` while held)
- Test: `tests/speechNote.test.js`

**Interfaces:**
- **`speechNote.mjs`:**
  - `joinNote(typed: string, spoken: string) -> string` trims both and joins them with a single space when both are non-empty.
  - `speechSupported(win) -> boolean` is true when `win.SpeechRecognition || win.webkitSpeechRecognition` exists.
- **`useSpeechNote({ onInterim(text), onFinal(text), onError(message) })`** returns `{ supported, holding, press(), release() }`.
  - Recognition uses `lang = "en-US"`, `interimResults = true` and `continuous = true`.
  - `release()` calls `stop()`, and the final text is delivered once `onend` fires.
  - A `not-allowed` error leads to `onError("Microphone blocked. Allow it in the browser and try again.")`.
- **`AiCallLive`:** while holding, the note box shows `joinNote(note, interim)`. On final, it sets `note = joinNote(note, final)`. Nothing is sent automatically.
  - Pointer events: `onPointerDown` → press; `onPointerUp`, `onPointerLeave` and `onPointerCancel` → release.

- [ ] **Step 1: Write the failing tests**
  - `joinNote("Offer", "Tuesday at 9") === "Offer Tuesday at 9"`.
  - `joinNote("", " hi ") === "hi"`.
  - `joinNote("x", "") === "x"`.
  - `speechSupported({webkitSpeechRecognition: function(){}}) === true`.
  - `speechSupported({}) === false`.

- [ ] **Step 2: Run them and see them fail**
  Run: `npx jest tests/speechNote.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** as specified. The button uses the `lucide-react` `Mic` icon, with the label "Hold to speak a note".

- [ ] **Step 4: Verify**
  Run: `npx jest tests/speechNote.test.js`, `npx jest`, `npm run build` and `npm run lint`. Expected: all PASS.

- [ ] **Step 5: Commit**
  `git commit -m "Drawer: hold to speak a note to the agent"`

---

## After the plan (not tasks for subagents)

1. Merge, deploy with `LISTEN_ENABLED=false`, then set it to true. No migration is needed.
2. Make a real test call (5160 → Main, as in 3a), covering:
   - the Live now list shows the inbound call;
   - Listen plays both voices within about 1 s;
   - a spoken note reaches Jack;
   - End call works on an inbound call;
   - Stop, then a tab close, both end the fork (check that the stream is stopped in the Twilio console);
   - Twilio's signature on the Media Streams upgrade is accepted. If Twilio does not sign this upgrade, the signature check refuses every fork; the fix then is a ruling that leaves the single-use secret as the only check.
