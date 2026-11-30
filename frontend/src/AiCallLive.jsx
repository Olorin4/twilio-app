import React, { useEffect, useRef, useState } from "react";
import { Headphones, Mic, PhoneOff, Send, Square } from "lucide-react";
import { apiFetch } from "./api";
import { readEvents } from "./CallAssist";
import { useListen } from "./useListen";
import { useSpeechNote } from "./useSpeechNote";
import { joinNote } from "./speechNote.mjs";
import {
  clock,
  endRetryDue,
  outcomeLabel,
  transcriptLines,
} from "./aiCall.mjs";

const MAX_NOTE = 1000;
const scope = (workspaceId) => ({ "X-Workspace-Id": workspaceId });

/* The AI call's state from GET /ai-calls/:sid and its event stream (the
same framing as Live Assist). Stops once the call has ended and its outcome
is known; reconnects otherwise. */
function useAiCall(workspaceId, callSid) {
  const [data, setData] = useState(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const path = `/ai-calls/${callSid}`;
    const options = { headers: scope(workspaceId), signal: controller.signal };
    let retry;
    const receive = (next) => {
      if (!controller.signal.aborted) setData(next);
      return next.status === "ended" && !!next.outcome;
    };
    async function connect() {
      try {
        const response = await apiFetch(path, options);
        if (response.status === 404) return setMissing(true);
        if (!response.ok) throw new Error();
        if (receive(await response.json())) return undefined;
        const events = await apiFetch(`${path}/events`, options);
        if (await readEvents(events, receive)) return undefined;
      } catch {
        // Keep the last state on screen while reconnecting.
      }
      if (!controller.signal.aborted) retry = setTimeout(connect, 1200);
      return undefined;
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [workspaceId, callSid]);
  return { data, missing };
}

/* Reattaches the drawer to an AI call still running in this workspace, after
a reload or a switch back from another workspace, so End call stays within
reach. onFound gets { workspaceId, callSid, personaName, brief, to } for the
newest open call; nothing happens when there is none. Owners only. */
export function useOpenAiCall(workspaceId, enabled, onFound) {
  const found = useRef(onFound);
  found.current = onFound;
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    apiFetch("/ai-calls/open", {
      headers: scope(workspaceId),
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : []))
      .then((calls) => {
        const call = Array.isArray(calls) ? calls[0] : null;
        if (!call || controller.signal.aborted) return;
        found.current({
          workspaceId,
          callSid: call.callSid,
          personaName: call.personaName,
          brief: call.brief,
          to: call.to,
        });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [workspaceId, enabled]);
}

async function post(workspaceId, url, body) {
  const response = await apiFetch(url, {
    method: "POST",
    headers: { ...scope(workspaceId), "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  if (response.ok) return;
  const data = await response.json().catch(() => ({}));
  throw new Error(data.error || "Something went wrong. Please try again.");
}

/* The drawer's view while an AI call runs, in the dial card's place: who is
calling whom and for how long, the running transcript, the brief, a note to
the agent (the person doesn't hear it) and End call. Once the call ends it
shows the outcome and Done. */
export default function AiCallLive({
  workspaceId,
  callSid,
  personaName,
  personName,
  brief,
  direction,
  onDone,
}) {
  const { data, missing } = useAiCall(workspaceId, callSid);
  const status = missing ? "ended" : data?.status || "ringing";
  const ended = status === "ended";
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [ending, setEnding] = useState(false);
  // When the server accepted End call; null until then.
  const [endSentAt, setEndSentAt] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const listen = useListen(workspaceId, callSid);
  // Spoken notes: the typed text at press time, and what is being heard.
  const typedAtPress = useRef("");
  const pressed = useRef(false);
  const [interim, setInterim] = useState("");
  const speech = useSpeechNote({
    onInterim: setInterim,
    // No final text (an error, or nothing heard) keeps the note as it was.
    onFinal: (text) => {
      if (text) setNote(joinNote(typedAtPress.current, text, MAX_NOTE));
      setInterim("");
    },
    onError: (text) => setFeedback({ ok: false, text }),
  });
  const transcriptRef = useRef(null);
  const titleRef = useRef(null);

  // The live view replaces the card whose Start button had focus.
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);

  // The clock stops when the call ends.
  useEffect(() => {
    if (ended) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ended]);

  // Listening ends with the call.
  const stopListening = listen.stop;
  useEffect(() => {
    if (ended) stopListening();
  }, [ended, stopListening]);

  // Speaking stops with the call, and the listen mix comes back.
  const releaseSpeech = speech.release;
  const setListenMuted = listen.setMuted;
  useEffect(() => {
    if (!ended) return;
    pressed.current = false;
    releaseSpeech();
    setListenMuted(false);
  }, [ended, releaseSpeech, setListenMuted]);

  const lines = transcriptLines(
    data?.transcript,
    personaName,
    data?.personName || personName,
  );
  useEffect(() => {
    const element = transcriptRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lines.length]);

  // An End the server accepted, on a call that keeps running (answered just
  // before its session registered): offer End call again. `now` ticks every
  // second while the call runs.
  useEffect(() => {
    if (!endRetryDue({ sentAt: endSentAt, now, status })) return;
    setEndSentAt(null);
    setEnding(false);
    setFeedback({
      ok: false,
      text: "The call is still going. Press End call again.",
    });
  }, [endSentAt, now, status]);

  const started = data?.startedAt ? new Date(data.startedAt).getTime() : null;
  const elapsed = started ? clock((now - started) / 1000) : clock(0);
  const person = data?.personName || personName || data?.to || "them";
  const persona = personaName || "The agent";
  const inbound = (data?.direction || direction) === "inbound";
  const result = missing ? "Call ended" : outcomeLabel(data?.outcome);

  const send = async (event) => {
    event.preventDefault();
    const text = note.trim();
    if (!text || sending || status !== "live") return;
    setSending(true);
    setFeedback(null);
    try {
      await post(workspaceId, `/ai-calls/${callSid}/notes`, { text });
      setNote("");
      setFeedback({ ok: true, text: `Sent to ${persona}.` });
    } catch (err) {
      setFeedback({ ok: false, text: err.message });
    } finally {
      setSending(false);
    }
  };

  // Hold to speak: your own voice is muted in the listen mix meanwhile so
  // it isn't played back at you.
  const pressMic = (event) => {
    // Only the primary button (or a touch or pen) holds to speak.
    if (event.button > 0) return;
    event.preventDefault();
    if (pressed.current) return;
    pressed.current = true;
    typedAtPress.current = note;
    setInterim("");
    setFeedback(null);
    listen.setMuted(true);
    speech.press();
  };
  const releaseMic = () => {
    if (!pressed.current) return;
    pressed.current = false;
    listen.setMuted(false);
    speech.release();
  };

  const end = async () => {
    if (ending || ended) return;
    setEnding(true);
    setFeedback(null);
    try {
      await post(workspaceId, `/ai-calls/${callSid}/end`);
      setEndSentAt(Date.now());
    } catch (err) {
      setFeedback({ ok: false, text: err.message });
      setEnding(false);
    }
  };

  return (
    <section className="ai-live" aria-label="AI call">
      <div className="card ai-live-card">
        <h3 className="ai-live-title" ref={titleRef} tabIndex={-1}>
          {!ended && <span className="live-dot" />}
          {inbound
            ? `${persona}, ${ended ? "answered" : "answering"} ${person}`
            : `${persona} ${ended ? "called" : "calling"} ${person}`}{" "}
          · {elapsed}
        </h3>
        <p className="about-muted" role="status">
          {missing
            ? "This call can no longer be found."
            : ended
              ? `Ended · ${result}`
              : status === "live"
                ? "Live"
                : "Ringing…"}
        </p>
        {data?.canListen && status === "live" && (
          <div className="ai-live-actions">
            {listen.state === "on" || listen.state === "starting" ? (
              <button
                type="button"
                className="button"
                disabled={listen.state === "starting"}
                onClick={listen.stop}
              >
                <Square size={14} />{" "}
                {listen.state === "starting" ? "Starting…" : "Stop listening"}
              </button>
            ) : (
              <button type="button" className="button" onClick={listen.start}>
                <Headphones size={14} /> Listen
              </button>
            )}
            {listen.state === "error" && (
              <span className="contact-form-error" role="alert">
                Couldn&apos;t start listening.
              </span>
            )}
          </div>
        )}
        <span className="about-label">Live transcript</span>
        <ol className="ai-transcript" ref={transcriptRef} aria-live="polite">
          {lines.length === 0 && (
            <li className="about-muted">
              {ended ? "Nothing was said." : "Waiting for them to answer…"}
            </li>
          )}
          {lines.map((line, index) => (
            <li key={index}>
              <strong>{line.who}:</strong> {line.text}
            </li>
          ))}
        </ol>
      </div>
      {!inbound && (
        <div className="card ai-live-card">
          <span className="about-label">Brief</span>
          <p className="ai-brief-text">
            {data?.brief || brief || "No brief for this call."}
          </p>
        </div>
      )}
      <div className="card ai-live-card">
        {ended ? (
          <div className="ai-live-actions">
            <strong>{result}</strong>
            <button
              type="button"
              className="button button-green"
              onClick={onDone}
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={send}>
            <label className="about-label" htmlFor="ai-note">
              Note to {persona} · they don&apos;t hear this
            </label>
            <textarea
              id="ai-note"
              className="ai-note"
              rows={2}
              maxLength={MAX_NOTE}
              value={
                speech.holding
                  ? joinNote(typedAtPress.current, interim, MAX_NOTE)
                  : note
              }
              readOnly={speech.holding}
              disabled={status !== "live"}
              onChange={(event) => setNote(event.target.value)}
              placeholder={
                status === "live"
                  ? `Tell ${persona} what to ask or say next`
                  : "You can send notes once they answer."
              }
            />
            <div className="ai-live-actions">
              <button
                className="button button-green"
                disabled={status !== "live" || sending || !note.trim()}
              >
                <Send size={14} /> {sending ? "Sending…" : "Send"}
              </button>
              {data?.listenEnabled && speech.supported && (
                <button
                  type="button"
                  className={`button${speech.holding ? " button-green" : ""}`}
                  aria-label="Hold to speak a note"
                  title="Hold to speak a note"
                  aria-pressed={speech.holding}
                  disabled={status !== "live" || sending}
                  style={{ touchAction: "none" }}
                  onPointerDown={pressMic}
                  onPointerUp={releaseMic}
                  onPointerLeave={releaseMic}
                  onPointerCancel={releaseMic}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  <Mic size={14} />{" "}
                  {speech.holding ? "Listening…" : "Hold to speak"}
                </button>
              )}
              <button
                type="button"
                className="hangup-button ai-end"
                disabled={ending}
                onClick={end}
              >
                <PhoneOff size={15} /> {ending ? "Ending…" : "End call"}
              </button>
            </div>
          </form>
        )}
        {feedback && (
          <p
            className={feedback.ok ? "sms-success" : "contact-form-error"}
            role={feedback.ok ? "status" : "alert"}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </section>
  );
}
