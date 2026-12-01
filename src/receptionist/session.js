/* One phone call with the AI receptionist, as a ConversationRelay session.

Twilio sends the caller's words as text; this turns each caller turn into an
agent turn and sends the reply back as text for Twilio to speak. It also owns
everything that makes a phone call different from a chat: the caller talking
over the agent, keyed-in digits, silence, a maximum length, and the caller
hanging up at any moment. Whatever happens, onFinished is called exactly once
with the record of the call. */

const {
  OFFER,
  usesIronWingOffer,
  enrollmentOpen,
  closedForHoliday,
} = require("./dispatchOffer");
const { isOpen } = require("./config");
const {
  callContext,
  fixedLines,
  NO_PROFILE_LINES,
  outboundCallContext,
  outboundFixedLines,
  voicemailLine,
  stripTags,
} = require("./prompt");
const { outcomesFor, KINDS } = require("./kinds");
const { callableNumber } = require("./phone");

const SILENCE_MS = 12_000;
const DTMF_PAUSE_MS = 2_000;
const CLOSE_GRACE_MS = 5_000;
const STILL_LIVE_NOTE =
  "(The caller spoke again before the call ended, so the call is still live.)";
// A call the agent places: how long a silent line waits before the agent
// opens, and how long the first turn waits for Twilio's answering-machine
// verdict.
const OUTBOUND_OPEN_MS = 3000;
const VERDICT_HOLD_MS = 4000;
const OPEN_NOTE =
  "(They answered but have not said anything yet. Open the call.)";
const NOTE_ARRIVED =
  "(A note from the business arrived; act on it if it fits, without mentioning it.)";
// Memory loaded while the greeting plays: how long the load may take from
// setup, and how long the first turn may wait for it once it would start.
const MEMORY_LOAD_MS = 1500;
const MEMORY_HOLD_MS = 2000;
const MEMORY_SKIPPED =
  "Receptionist memory not used: load failed or timed out.";
const MEMORY_CACHE = { type: "ephemeral", ttl: "1h" };

// How long to let the voicemail line play before hanging up. A recording
// that is cut off loses the callback number, so this is not capped like
// speakMs and leaves a margin for the number read digit by digit.
const voicemailMs = (text) => String(text).length * 80 + 2000;

// Roughly how long the voice takes to say `text`. Twilio does not report
// when speech has finished, so waits that must not cut the agent off (the
// goodbye before hanging up, the silence check) are sized from this.
function speakMs(text) {
  return Math.min(12_000, Math.max(1_500, String(text || "").length * 70));
}

// The part of `text` the caller heard, given what Twilio says was spoken
// before the interruption.
function heardPart(text, heard) {
  if (!heard) return "";
  for (let length = Math.min(text.length, heard.length); length > 0; length--)
    if (heard.endsWith(text.slice(0, length))) return text.slice(0, length);
  return heard;
}

// What the session needs from the call's agent profile, copied when the
// call starts, so an edit saved during the call does not change it. With no
// profile (it could not be read) the lines name no business and there is no
// greeting to record: the relay spoke whatever greeting it was given. A
// call the agent places has no greeting and its own lines.
function fromProfile(profile, direction) {
  const kind = KINDS.includes(profile?.kind) ? profile.kind : null;
  if (direction === "outbound")
    return {
      kind,
      greeting: "",
      lines: Object.freeze({ ...outboundFixedLines(profile || {}) }),
      spokeOutcome: outcomesFor(kind || "receptionist", direction)[0],
    };
  return {
    kind,
    greeting: (profile && profile.greeting) || "",
    lines: Object.freeze({
      ...(kind ? fixedLines(profile) : NO_PROFILE_LINES),
    }),
    // A caller who spoke and then went quiet, or ran out of time, is
    // recorded as a genuine caller of this kind: lead, message or
    // support_request.
    spokeOutcome: outcomesFor(kind || "receptionist")[0],
  };
}

function createSession({
  send,
  close,
  agent,
  config,
  context,
  profile,
  onFinished,
  now = Date.now,
  direction = "inbound",
  onTranscript,
  // The person's <history> block: a string, or { load } returning a promise
  // of one. Empty means none.
  memory = null,
  onMemory,
}) {
  const outbound = direction === "outbound";
  const { kind, greeting, lines, spokeOutcome } = fromProfile(
    profile,
    direction,
  );
  let history = null; // null until setup
  const transcript = [];
  let greetingEntry = null;
  let carrier = null;
  let callerSpoke = false;
  let finished = false;
  let current = null; // the running turn's AbortController
  let queue = Promise.resolve();
  // The offer's call context would replace an outbound call's own.
  const ironWingOffer = !outbound && usesIronWingOffer(profile);
  let firstOfferCallback;
  let pendingEnd = null; // { outcome, callbackPromise } while the goodbye plays
  let endInterrupted = false;
  let wrapUp = false;
  let silenceStage = 0;
  let dtmf = "";
  let silenceTimer;
  let endTimer;
  let dtmfTimer;
  let maxTimer;
  // Outbound only. Until the first agent turn has been spoken, the call is
  // opening: the person may be a voicemail greeting, so the agent's first
  // words wait for Twilio's verdict (`gatePassed`).
  let opened = !outbound;
  let gatePassed = !outbound;
  let hold = null; // { done, restart } while a first turn waits
  let openTimer = null;
  let earlyVerdict = null; // a verdict that arrived before setup
  // The call is ending and nothing the person says will stop it: the
  // voicemail line, or the owner's End call.
  let finalEnd = false;
  const pendingNotes = [];
  // Agent tokens have gone out without a closing `last` token, and Twilio
  // has not cut them off: the next fixed line must not be glued onto them.
  let streamOpen = false;
  // The memory the call uses, frozen once settled. While a load is running,
  // `memorySettled` is false and turns wait on `memoryReady`.
  let memoryText = "";
  let memorySettled = true;
  let memoryReady = null;
  let settleMemory = null;
  let memoryHoldStarted = false;
  let memoryLoadTimer;
  let memoryHoldTimer;

  // The live view's copy of the transcript. Never worth failing a call over.
  function transcriptChanged() {
    if (!onTranscript) return;
    try {
      onTranscript(transcript.map((entry) => ({ ...entry })));
    } catch (error) {
      console.error("Receptionist transcript update failed:", error.message);
    }
  }

  function safeSend(message) {
    try {
      send(message);
    } catch (error) {
      console.error("Receptionist send failed:", error.message);
    }
  }

  // Runs `task` after everything already queued, so turns and the
  // bookkeeping that follows an interruption never interleave.
  function enqueue(task) {
    queue = queue.then(task).catch((error) => {
      console.error("Receptionist session step failed:", error.message);
    });
    return queue;
  }

  // The agent's token counts, for the cost of the call. Never worth failing
  // the end of a call over.
  function usageSoFar() {
    try {
      return agent.usage?.() || [];
    } catch {
      return [];
    }
  }

  function finish(outcome, callbackPromise) {
    if (finished) return;
    finished = true;
    for (const timer of [
      silenceTimer,
      endTimer,
      dtmfTimer,
      maxTimer,
      openTimer,
      memoryLoadTimer,
      memoryHoldTimer,
    ])
      clearTimeout(timer);
    current?.abort();
    try {
      onFinished({
        callSid: context.callSid,
        outcome,
        callbackPromise: callbackPromise || null,
        ...(outcome === "lead" &&
          firstOfferCallback && { offerCallback: firstOfferCallback }),
        carrier,
        transcript,
        callerSpoke,
        usage: usageSoFar(),
      });
    } catch (error) {
      console.error("Receptionist finish handler failed:", error.message);
    }
  }

  function startSilenceTimer(afterText) {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(onSilence, speakMs(afterText) + SILENCE_MS);
  }

  function sayFixed(line, extra = {}) {
    transcript.push({ role: "agent", text: line });
    transcriptChanged();
    if (history) history.push({ role: "assistant", content: line });
    streamOpen = false;
    safeSend({ type: "text", token: line, last: true, ...extra });
  }

  // A fixed line that replaces a turn the session has just aborted. Twilio
  // still speaks whatever of that turn it was sent, so the line follows it
  // after a space and closes the talk cycle.
  function sayFixedAfterAbort(line, extra) {
    if (streamOpen) safeSend({ type: "text", token: " ", last: false });
    sayFixed(line, extra);
  }

  // Ends the session once the closing words have had time to play.
  function scheduleEnd(
    outcome,
    closingWords,
    callbackPromise,
    waitMs = speakMs(closingWords),
  ) {
    clearTimeout(silenceTimer);
    pendingEnd = { outcome, callbackPromise };
    endTimer = setTimeout(() => {
      if (finished) return;
      safeSend({ type: "end", handoffData: JSON.stringify({ outcome }) });
      finish(outcome, callbackPromise);
      // Twilio closes the socket after an end message; this is the backstop.
      const timer = setTimeout(() => close?.(), CLOSE_GRACE_MS);
      timer.unref?.();
    }, waitMs);
  }

  // Hangs up now, with nothing more to say.
  function endNow(outcome) {
    safeSend({ type: "end", handoffData: JSON.stringify({ outcome }) });
    finish(outcome);
    const timer = setTimeout(() => close?.(), CLOSE_GRACE_MS);
    timer.unref?.();
  }

  function onSilence() {
    if (finished || pendingEnd || current) return;
    // An owner note that arrived during the last turn, and the person has
    // said nothing since: the agent acts on it rather than asking whether
    // they are still there. Speech restarts this timer, so the agent never
    // starts over them.
    if (opened && !finalEnd && pendingNotes.length) {
      enqueue(() => {
        if (finished || pendingEnd || current || finalEnd) return;
        if (!pendingNotes.length) return;
        return agentTurn(NOTE_ARRIVED);
      });
      return;
    }
    if (silenceStage === 0) {
      silenceStage = 1;
      sayFixed(lines.stillThere);
      startSilenceTimer(lines.stillThere);
      return;
    }
    sayFixed(lines.silentEnd);
    scheduleEnd(callerSpoke ? spokeOutcome : "abandoned", lines.silentEnd);
  }

  async function callerTurn(text) {
    if (finished || !history) return;
    if (pendingEnd?.outcome === "failed") return; // the agent is down
    if (finalEnd) return;
    clearTimeout(silenceTimer);
    silenceStage = 0;
    callerSpoke = true;
    const continued = Boolean(pendingEnd) || endInterrupted;
    if (pendingEnd) {
      // The caller spoke over the goodbye: stay on the line.
      clearTimeout(endTimer);
      pendingEnd = null;
    }
    endInterrupted = false;
    // The caller's words (and keyed digits) must not pose as the app's own
    // tags, such as caller notes or an owner note, in either direction.
    text = stripTags(text);
    if (ironWingOffer)
      history[0].content = withMemory(currentCallContext(new Date(now())));
    history.push({
      role: "user",
      content: continued ? `${STILL_LIVE_NOTE} ${text}` : text,
    });
    transcript.push({ role: "caller", text });
    transcriptChanged();

    if (wrapUp) {
      sayFixed(lines.wrapUp);
      scheduleEnd(spokeOutcome, lines.wrapUp);
      return;
    }

    await agentTurn();
  }

  // Resolves true once an outbound call's first turn may speak: the verdict
  // says a person (or cannot tell), or the hold ran out. Resolves false if
  // the turn is superseded or the call ends first. Someone still talking,
  // which a voicemail greeting does until the beep, restarts the hold.
  function verdictGate(signal) {
    return new Promise((resolve) => {
      let timer;
      const done = (go) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (hold?.done === done) hold = null;
        resolve(go);
      };
      const onAbort = () => done(false);
      const restart = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          gatePassed = true;
          done(true);
        }, VERDICT_HOLD_MS);
      };
      signal.addEventListener("abort", onAbort);
      hold = { done, restart };
      restart();
    });
  }

  // The first user message's content for this call context: the plain
  // string with no memory, or the memory as a cached block before it. The
  // memory never changes during the call, so later turns read it from cache.
  function withMemory(callContextText) {
    if (!memoryText) return callContextText;
    return [
      { type: "text", text: memoryText, cache_control: { ...MEMORY_CACHE } },
      { type: "text", text: callContextText },
    ];
  }

  // Puts the memory in front of the call context, once, if there is any.
  function useMemory(text) {
    if (typeof text !== "string" || !text.trim() || memoryText) return;
    if (typeof history?.[0]?.content !== "string") return;
    memoryText = text;
    history[0].content = withMemory(history[0].content);
    try {
      onMemory?.(text);
    } catch {
      // A fixed line: the handler's error could name the number.
      console.error("Receptionist memory handler failed.");
    }
  }

  // Starts loading the memory while the greeting plays. Whatever it yields
  // within MEMORY_LOAD_MS is used; a failure or a timeout means none.
  function loadMemory(load) {
    memorySettled = false;
    let ready;
    memoryReady = new Promise((resolve) => {
      ready = resolve;
    });
    settleMemory = (text, failed) => {
      if (memorySettled) return;
      memorySettled = true;
      clearTimeout(memoryLoadTimer);
      clearTimeout(memoryHoldTimer);
      if (failed) console.error(MEMORY_SKIPPED);
      if (!finished) useMemory(text);
      ready();
    };
    memoryLoadTimer = setTimeout(() => settleMemory("", true), MEMORY_LOAD_MS);
    let loading;
    try {
      loading = Promise.resolve(load());
    } catch (error) {
      loading = Promise.reject(error);
    }
    loading.then(
      (text) => settleMemory(text, false),
      () => settleMemory("", true),
    );
  }

  // While the memory is loading, a promise that settles when the turn may
  // go on: the memory has settled, the first turn has waited MEMORY_HOLD_MS,
  // or the turn was superseded. Null when there is nothing to wait for.
  function memoryGate(signal) {
    if (memorySettled) return null;
    if (!memoryHoldStarted) {
      memoryHoldStarted = true;
      memoryHoldTimer = setTimeout(
        () => settleMemory("", true),
        MEMORY_HOLD_MS,
      );
    }
    return new Promise((resolve) => {
      const done = () => {
        signal.removeEventListener("abort", done);
        resolve();
      };
      signal.addEventListener("abort", done);
      memoryReady.then(done);
    });
  }

  // Owner notes ride on the user message about to go to the model.
  function attachNotes() {
    if (!pendingNotes.length) return;
    const last = history.at(-1);
    if (last?.role !== "user" || typeof last.content !== "string") return;
    history[history.length - 1] = {
      ...last,
      content: [last.content, ...pendingNotes.splice(0)].join("\n\n"),
    };
  }

  // One agent turn on the history as it stands. `prompt` is a user message
  // from the app, not the person, added only once the turn may speak.
  async function agentTurn(prompt) {
    clearTimeout(openTimer);
    openTimer = null;
    const controller = new AbortController();
    current = controller;
    // Both holds run from now; the turn goes when the later one ends.
    const memoryWait = memoryGate(controller.signal);
    if (!gatePassed) {
      const go = await verdictGate(controller.signal);
      if (!go || finished || finalEnd) {
        if (current === controller) current = null;
        return;
      }
    }
    if (memoryWait) {
      await memoryWait;
      if (controller.signal.aborted || finished || finalEnd) {
        if (current === controller) current = null;
        return;
      }
    }
    if (prompt) history.push({ role: "user", content: prompt });
    attachNotes();
    let streamed = false;
    const result = await agent.runTurn(history, {
      signal: controller.signal,
      onText: (token) => {
        if (finished || controller.signal.aborted) return;
        streamed = true;
        streamOpen = true;
        safeSend({ type: "text", token, last: false });
      },
    });
    if (current === controller) current = null;
    history = result.history;
    // The latest lookup wins: a corrected number that matched nobody clears
    // a carrier the caller has just said is not theirs.
    if (result.lookedUp === "found") carrier = result.carrier;
    else if (result.lookedUp === "no_match") carrier = null;
    if (result.spoken) {
      transcript.push({ role: "agent", text: result.spoken });
      transcriptChanged();
      opened = true;
    }
    // Interrupted or superseded: Twilio has already stopped speaking, and
    // whatever comes next is queued behind this.
    if (finished || controller.signal.aborted) return;

    if (result.failed) {
      if (streamed) safeSend({ type: "text", token: " ", last: false });
      sayFixed(lines.fallback);
      scheduleEnd("failed", lines.fallback);
      return;
    }
    streamOpen = false;
    safeSend({ type: "text", token: "", last: true });
    if (result.end) {
      const requestedAt = new Date(now());
      const callbackNumber =
        callableNumber(result.end.offerCallbackNumber) ||
        callableNumber(context.from);
      if (
        ironWingOffer &&
        !firstOfferCallback &&
        result.end.outcome === "lead" &&
        result.end.callbackPromise &&
        result.end.offerCallbackNumber !== undefined &&
        callbackNumber
      ) {
        firstOfferCallback = {
          offer: OFFER,
          received_at: requestedAt.toISOString(),
          status: enrollmentOpen(requestedAt) ? "pending_review" : "closed",
          callbackNumber,
        };
      }
      scheduleEnd(
        result.end.outcome,
        result.spoken,
        result.end.callbackPromise,
      );
    } else startSilenceTimer(result.spoken);
  }

  // Rewrites the last thing the agent said to what the caller actually heard.
  function applyInterrupt(heard) {
    if (finished || !history) return;
    const lastSpoken = transcript.findLast((entry) => entry.role === "agent");
    // The greeting cannot be interrupted, so it is never the line cut short.
    if (lastSpoken && lastSpoken !== greetingEntry) {
      // A reply the caller heard none of was never part of the call: drop it
      // rather than keep a blank line.
      if (heard) lastSpoken.text = heard;
      else transcript.splice(transcript.indexOf(lastSpoken), 1);
      transcriptChanged();
    }
    const index = history.findLastIndex((m) => m.role === "assistant");
    if (index < 0) return;
    const message = history[index];
    if (typeof message.content === "string") {
      message.content = heardPart(message.content, heard) || message.content;
      return;
    }
    const block = message.content.findLast((b) => b.type === "text");
    if (!block) return;
    const kept = heardPart(block.text, heard);
    const content = kept
      ? message.content.map((b) => (b === block ? { ...b, text: kept } : b))
      : message.content.filter((b) => b !== block);
    if (content.length) history[index] = { ...message, content };
    else history.splice(index, 1);
  }

  function onInterrupt(heard) {
    if (finished) return queue;
    streamOpen = false; // Twilio has stopped speaking
    current?.abort();
    if (pendingEnd && pendingEnd.outcome !== "failed" && !finalEnd) {
      clearTimeout(endTimer);
      pendingEnd = null;
      endInterrupted = true;
    }
    return enqueue(() => {
      applyInterrupt(heard);
      if (!finished && !pendingEnd) startSilenceTimer("");
    });
  }

  function onDigit(digit) {
    if (finished || !history) return queue;
    clearTimeout(dtmfTimer);
    clearTimeout(silenceTimer);
    const submit = () => {
      const digits = dtmf;
      dtmf = "";
      if (!digits) return queue;
      current?.abort();
      return enqueue(() => callerTurn(`(keyed in) ${digits}`));
    };
    if (digit === "#") {
      if (dtmf) return submit();
    } else if (digit === "*") dtmf = "";
    else if (/^\d$/.test(digit)) dtmf += digit;
    if (dtmf) dtmfTimer = setTimeout(submit, DTMF_PAUSE_MS);
    // A stray key with nothing to submit must not leave the call unwatched.
    else if (!current && !pendingEnd) startSilenceTimer("");
    return queue;
  }

  function currentCallContext(at) {
    const holiday =
      ironWingOffer && closedForHoliday(at, config.hours.timeZone);
    return callContext({
      fromKnown: Boolean(callableNumber(context.from)),
      open: !holiday && isOpen(at, config.hours),
      holiday,
      hours: config.hours,
      now: at,
      kind,
      offerEnrollmentOpen: ironWingOffer ? enrollmentOpen(at) : undefined,
      // A saved contact's notes; agentTwiml carries none for anyone else.
      callerNotes: context.callerNotes || "",
      // A verified caller saved as a driver or broker; only a dispatcher is
      // told, as only a dispatcher gets the open rules for them.
      contactType: kind === "dispatcher" ? context.contactType : undefined,
    });
  }

  function outboundContext(at) {
    return outboundCallContext({
      now: at,
      personName: context.personName,
      personNumber: context.personNumber ?? context.from,
      personZone: context.personZone,
      lineLabel: context.lineLabel,
      lineNumber: context.lineNumber,
      callerNotes: context.callerNotes || "",
      brief: context.brief || "",
    });
  }

  // Nobody has spoken since the call connected: the agent opens.
  function onOpenTimer() {
    openTimer = null;
    if (finished || opened || current || pendingEnd || finalEnd) return;
    enqueue(() => {
      if (finished || opened || current || pendingEnd || finalEnd) return;
      if (callerSpoke) return; // their words started a turn meanwhile
      return agentTurn(OPEN_NOTE);
    });
  }

  function startOpenTimer() {
    clearTimeout(openTimer);
    openTimer = setTimeout(onOpenTimer, OUTBOUND_OPEN_MS);
  }

  function onSetup() {
    if (history || finished) return queue;
    const at = new Date(now());
    history = [
      {
        role: "user",
        content: outbound ? outboundContext(at) : currentCallContext(at),
      },
    ];
    if (typeof memory?.load === "function") loadMemory(memory.load);
    else useMemory(memory);
    if (greeting) {
      history.push({ role: "assistant", content: greeting });
      greetingEntry = { role: "agent", text: greeting };
      transcript.push(greetingEntry);
      transcriptChanged();
    }
    Promise.resolve()
      .then(() => agent.prewarm())
      .catch(() => {});
    if (outbound) startOpenTimer();
    else startSilenceTimer(greeting);
    maxTimer = setTimeout(() => {
      wrapUp = true;
    }, config.maxCallSeconds * 1000);
    if (earlyVerdict) machineVerdict(earlyVerdict);
    return queue;
  }

  // Twilio's answering-machine verdict (AnsweredBy). Only the opening of an
  // outbound call acts on it; later verdicts are recorded by the caller.
  function machineVerdict(answeredBy) {
    if (!outbound || finished || opened || finalEnd) return queue;
    if (!history) {
      earlyVerdict = answeredBy;
      return queue;
    }
    if (answeredBy === "human" || answeredBy === "unknown") {
      gatePassed = true;
      hold?.done(true);
      return queue;
    }
    if (answeredBy === "fax") {
      finalEnd = true;
      endNow("no_answer");
      return queue;
    }
    if (!/^machine_end_/.test(String(answeredBy)) || pendingEnd) return queue;
    // The greeting has ended: leave the message and hang up.
    finalEnd = true;
    current?.abort();
    for (const timer of [silenceTimer, dtmfTimer, openTimer])
      clearTimeout(timer);
    return enqueue(() => {
      if (finished) return;
      const line = voicemailLine({
        personName: context.personName,
        personaName: profile?.personaName,
        companyName: profile?.companyName,
        lineNumber: context.lineNumber,
      });
      // Any of an aborted opener already sent is spoken first, and may be
      // on the recording before this. The line itself must not be cut off
      // by noise on the line.
      sayFixedAfterAbort(line, { interruptible: false });
      scheduleEnd("voicemail", line, undefined, voicemailMs(line));
    });
  }

  // A note the owner typed during a call, inbound or outbound, kept as
  // typed. It goes to the model with the next turn; an agent waiting in
  // silence takes a turn for it now. A note that arrives mid-turn rides on the person's
  // next words, or on a turn of its own if they stay silent (onSilence).
  function ownerNote(text) {
    if (finished) return queue;
    pendingNotes.push(`<owner_note>\n${text}\n</owner_note>`);
    if (!history || !opened || current || pendingEnd || finalEnd) return queue;
    return enqueue(() => {
      if (!pendingNotes.length || finished || current) return;
      if (pendingEnd || finalEnd) return;
      clearTimeout(silenceTimer);
      return agentTurn(NOTE_ARRIVED);
    });
  }

  // The owner's End call on a connected call, inbound or outbound.
  function endByOwner() {
    if (finished || finalEnd) return queue;
    finalEnd = true;
    if (!history) {
      endNow("abandoned");
      return queue;
    }
    // A goodbye is already playing: let it finish, but nothing reopens the
    // call now.
    if (pendingEnd) return queue;
    current?.abort();
    for (const timer of [silenceTimer, dtmfTimer, openTimer])
      clearTimeout(timer);
    return enqueue(() => {
      if (finished) return;
      sayFixedAfterAbort(lines.wrapUp);
      scheduleEnd(callerSpoke ? spokeOutcome : "abandoned", lines.wrapUp);
    });
  }

  // Takes one parsed message from Twilio. The returned promise settles when
  // the message has been fully handled.
  function handle(message) {
    if (!message || typeof message !== "object" || finished) return queue;
    switch (message.type) {
      case "setup":
        return onSetup();
      case "prompt":
        if (!history) return queue;
        // A partial transcript is not a turn, but it does mean the caller is
        // talking: hold the "are you still there?" check while they are.
        if (message.last !== true) {
          // Someone talking while an outbound call opens, often a voicemail
          // greeting: the agent does not start over them.
          if (!opened) {
            if (openTimer) startOpenTimer();
            hold?.restart();
          }
          if (!current && !pendingEnd) {
            silenceStage = 0;
            startSilenceTimer("");
          }
          return queue;
        }
        if (
          typeof message.voicePrompt !== "string" ||
          !message.voicePrompt.trim()
        )
          return queue;
        current?.abort();
        clearTimeout(openTimer);
        openTimer = null;
        return enqueue(() => callerTurn(message.voicePrompt.trim()));
      case "dtmf":
        return onDigit(String(message.digit ?? ""));
      case "interrupt":
        return onInterrupt(
          typeof message.utteranceUntilInterrupt === "string"
            ? message.utteranceUntilInterrupt.trim()
            : "",
        );
      case "error":
        console.error("ConversationRelay error:", message.description);
        return queue;
      default:
        return queue;
    }
  }

  // The socket closed, for any reason. Lets a turn that is being aborted
  // settle first, so its part of the transcript is not lost.
  function closed() {
    if (finished) return queue;
    current?.abort();
    for (const timer of [
      silenceTimer,
      endTimer,
      dtmfTimer,
      maxTimer,
      openTimer,
      memoryLoadTimer,
      memoryHoldTimer,
    ])
      clearTimeout(timer);
    return enqueue(() =>
      finish(
        pendingEnd?.outcome || (callerSpoke ? spokeOutcome : "abandoned"),
        pendingEnd?.callbackPromise,
      ),
    );
  }

  return { handle, closed, machineVerdict, ownerNote, endByOwner };
}

module.exports = {
  createSession,
  speakMs,
  OUTBOUND_OPEN_MS,
  VERDICT_HOLD_MS,
  MEMORY_LOAD_MS,
  MEMORY_HOLD_MS,
};
