import React, { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Bot,
  Grid3x3,
  Mic,
  MicOff,
  Phone,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { apiFetch } from "./api";
import { agentLabel, startDisabledReason } from "./aiCall.mjs";

const E164 = /^\+[1-9]\d{7,14}$/;
const MAX_BRIEF = 4000;
const scope = (workspaceId) => ({ "X-Workspace-Id": workspaceId });
const agentKey = (agent) => `${agent.agentProfileId}:${agent.numberId}`;

/* The phone drawer's top card, shared by both modes so they mirror each
other: the line control, the number, then one fixed-height slot (the keypad
or the brief) and the action (Call or Start AI call) in the same place.
onModeChange is left out for people who can't place AI calls, which hides
the switch. */
export default function DialCard({
  mode,
  onModeChange,
  modeLocked = false,
  status,
  lineControl,
  numberInput,
  body,
  action,
}) {
  return (
    <section
      className={`dial-card card${mode === "ai" ? " dial-card-ai" : ""}`}
      aria-label={mode === "ai" ? "AI call" : "Phone dialer"}
    >
      {onModeChange && (
        <div className="dial-mode" role="group" aria-label="Who calls">
          {[
            ["call", "I call"],
            ["ai", "AI calls"],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              disabled={modeLocked && mode !== value}
              onClick={() => onModeChange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {status}
      {lineControl}
      {numberInput}
      {body}
      {action}
    </section>
  );
}

// "I call" mode's pieces, as the dial card has always shown them.

// Whether the browser phone is connected, with the button that connects it.
export function PhoneStatus({ connection, onConnect }) {
  const online = connection === "online";
  return (
    <>
      <div className={`phone-status ${online ? "ready" : ""}`}>
        <span className="status-pulse" />
        <span>
          {online
            ? "Ready to make and receive calls and messages"
            : connection === "connecting"
              ? "Connecting to your phone…"
              : "Connect your phone to get started"}
        </span>
      </div>
      {!online && (
        <button
          className="connect-button"
          disabled={connection === "connecting"}
          onClick={onConnect}
        >
          <AudioLines size={17} />
          {connection === "connecting" ? "Connecting…" : "Connect phone"}
        </button>
      )}
    </>
  );
}

// Mute and the in-call keypad toggle, shown while a call is live.
export function CallActions({ muted, onMute, keypadOpen, onKeypad }) {
  return (
    <div className="call-actions">
      <button type="button" className="call-action-button" onClick={onMute}>
        {muted ? <MicOff size={17} /> : <Mic size={17} />}
        {muted ? "Unmute" : "Mute"}
      </button>
      <button
        type="button"
        className="call-action-button"
        aria-expanded={keypadOpen}
        aria-controls="phone-keypad"
        onClick={onKeypad}
      >
        <Grid3x3 size={17} />
        {keypadOpen ? "Hide keypad" : "Keypad"}
      </button>
    </div>
  );
}

// Call and Send message, the send result, and the Twilio footer.
export function DialActions({
  running,
  preparing,
  canCall,
  onCall,
  smsSending,
  smsDisabled,
  onSms,
  feedback,
}) {
  return (
    <>
      <div className="dial-buttons">
        {!running && (
          <button className="call-button" disabled={!canCall} onClick={onCall}>
            <Phone size={18} /> {preparing ? "Preparing…" : "Call number"}
          </button>
        )}
        <button
          className="button sms-button"
          type="button"
          disabled={smsDisabled}
          onClick={onSms}
        >
          <Send size={16} /> {smsSending ? "Sending…" : "Send message"}
        </button>
      </div>
      {feedback && (
        <p
          className={feedback.success ? "sms-success" : "contact-form-error"}
          role="status"
        >
          {feedback.text}
        </p>
      )}
      <div className="dial-footer">
        <ShieldCheck size={14} />
        <span>Connected securely with Twilio</span>
      </div>
    </>
  );
}

// A member with several lines chooses which one calls and texts.
export function LineSelect({ lines, value, disabled, onChange }) {
  return (
    <div className="dial-field">
      <label htmlFor="caller-id">CALL AND TEXT FROM</label>
      <select
        id="caller-id"
        className="caller-id-select"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {lines.map((line) => (
          <option key={line.numberId} value={line.numberId}>
            {line.label
              ? `${line.label} · ${line.phoneNumber}`
              : line.phoneNumber}
          </option>
        ))}
      </select>
    </div>
  );
}

// The text message editor, laid over the keypad.
export function SmsEditor({ body, onChange, onClose }) {
  return (
    <div className="sms-editor">
      <div className="sms-editor-heading">
        <label htmlFor="sms-body">Message</label>
        <button
          type="button"
          className="icon-button"
          aria-label="Close message editor"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      <textarea
        id="sms-body"
        autoFocus
        maxLength={1600}
        value={body}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write your message"
      />
      <small>
        {body.length}/1600 characters · Only message recipients who have
        consented.
      </small>
    </div>
  );
}

const KEYS = [
  ["1", ""],
  ["2", "ABC"],
  ["3", "DEF"],
  ["4", "GHI"],
  ["5", "JKL"],
  ["6", "MNO"],
  ["7", "PQRS"],
  ["8", "TUV"],
  ["9", "WXYZ"],
  ["*", ""],
  ["0", "+"],
  ["#", ""],
];

// The dial pad; during a live call it sends tones and hides until opened.
export function Keypad({ live, open, smsOpen, disabled, onPress }) {
  return (
    <div
      id="phone-keypad"
      className="keypad"
      hidden={live && !open}
      inert={smsOpen ? true : undefined}
      aria-label={live ? "Call keypad" : "Dial pad"}
    >
      {KEYS.map(([value, letters]) => (
        <button
          key={value}
          type="button"
          disabled={disabled}
          onClick={() => onPress(value)}
          aria-label={`Digit ${value}`}
        >
          <span>{value}</span>
          <small>{letters || "\u00a0"}</small>
        </button>
      ))}
    </div>
  );
}

// After the live view gives way to the dial card, focus goes back to the
// mode switch: the button that had it (Done) is gone.
export function focusModeSwitch() {
  requestAnimationFrame(() =>
    document
      .querySelector('#phone-drawer .dial-mode [aria-pressed="true"]')
      ?.focus(),
  );
}

// The workspace's agents that can place calls, once per line they answer.
// Read each time "AI calls" mode is entered.
function useAgents(workspaceId, active) {
  const [state, setState] = useState({ workspaceId: null, agents: null });
  const [error, setError] = useState("");
  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    setError("");
    apiFetch("/ai-calls/agents", {
      headers: scope(workspaceId),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok)
          throw new Error(data.error || "Could not load the agents.");
        setState({ workspaceId, agents: Array.isArray(data) ? data : [] });
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err.message || "Could not load the agents.");
      });
    return () => controller.abort();
  }, [workspaceId, active]);
  return {
    agents: state.workspaceId === workspaceId ? state.agents : null,
    error,
  };
}

// Whether the person may be called now, rechecked each minute. The answer
// carries the number it is for, so a stale one never enables Start.
function useCallWindow(workspaceId, to) {
  const [hours, setHours] = useState(null);
  useEffect(() => {
    if (!E164.test(to)) return undefined;
    const controller = new AbortController();
    const check = () =>
      apiFetch(`/ai-calls/window?to=${encodeURIComponent(to)}`, {
        headers: scope(workspaceId),
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (data && !controller.signal.aborted) setHours({ ...data, to });
        })
        .catch(() => {});
    // Typing a number changes it on every key; ask once it settles.
    const first = setTimeout(check, 250);
    const timer = setInterval(check, 60000);
    return () => {
      controller.abort();
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [workspaceId, to]);
  return hours?.to === to ? hours : null;
}

/* The dial card's slots in "AI calls" mode: the agent picker, the brief in
the keypad's place and Start AI call in the Call button's place. A hook, not
a component, so the drawer keeps one DialCard across both modes and the
focused switch button survives a switch. draft ({ agentKey, personaName,
brief }) is kept by the drawer, so switching modes doesn't lose the brief.
active is false in "I call" mode: nothing is fetched then. */
export function useAiDial({
  active,
  workspaceId,
  to,
  draft,
  onDraftChange,
  onStarted,
}) {
  const { agents, error: agentsError } = useAgents(workspaceId, active);
  const hours = useCallWindow(workspaceId, active ? to : "");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  useEffect(() => setError(""), [workspaceId]);
  const agent =
    agents?.find((item) => agentKey(item) === draft.agentKey) ||
    agents?.[0] ||
    null;
  const persona = agent?.personaName || "The agent";

  // The persona labels the caller notes under the card.
  useEffect(() => {
    // Until the list loads, keep the agent chosen before.
    if (!active || !agents) return;
    const key = agent ? agentKey(agent) : "";
    const personaName = agent?.personaName || "";
    if (key !== draft.agentKey || personaName !== draft.personaName)
      onDraftChange({ ...draft, agentKey: key, personaName });
  }, [active, agents, agent, draft, onDraftChange]);

  const reason = startDisabledReason({
    agent,
    to,
    window: hours,
    starting,
  });
  const start = async () => {
    if (inFlight.current || reason) return;
    inFlight.current = true;
    setStarting(true);
    setError("");
    const brief = draft.brief.trim();
    try {
      let response;
      try {
        response = await apiFetch("/ai-calls", {
          method: "POST",
          headers: {
            ...scope(workspaceId),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            agentProfileId: agent.agentProfileId,
            numberId: agent.numberId,
            to,
            brief,
          }),
        });
      } catch {
        throw new Error(
          "Could not confirm the AI call started. Check Leads before trying again.",
        );
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(data.error || "Could not start the AI call.");
      onStarted({
        workspaceId,
        callSid: data.callSid,
        personaName: agent.personaName,
        brief,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  };

  const noAgents = agents && agents.length === 0;
  return {
    starting,
    status: (agentsError || noAgents) && (
      <p className="notice error dial-ai-notice" role="alert">
        {agentsError ||
          "No agent can place calls yet. In Settings, give an agent instructions for placing calls and a line."}
      </p>
    ),
    lineControl: (
      <div className="dial-field">
        <label htmlFor="ai-agent">AGENT · CALLS FROM ITS OWN LINE</label>
        <select
          id="ai-agent"
          className="caller-id-select"
          value={agent ? agentKey(agent) : ""}
          disabled={starting || !agents?.length}
          onChange={(event) =>
            onDraftChange({ ...draft, agentKey: event.target.value })
          }
        >
          {!agents?.length && (
            <option value="">
              {agents ? "No agent can place calls" : "Loading agents…"}
            </option>
          )}
          {(agents || []).map((item) => (
            <option key={agentKey(item)} value={agentKey(item)}>
              {agentLabel(item)}
            </option>
          ))}
        </select>
      </div>
    ),
    body: (
      <div className="dial-brief">
        <label htmlFor="ai-brief">
          Brief · this call only · {persona} gets this
        </label>
        <textarea
          id="ai-brief"
          maxLength={MAX_BRIEF}
          value={draft.brief}
          disabled={starting}
          onChange={(event) =>
            onDraftChange({ ...draft, brief: event.target.value })
          }
          placeholder="What should the call find out or tell them?"
        />
        <small>
          {draft.brief.length}/{MAX_BRIEF} characters · Not saved for the next
          call.
        </small>
      </div>
    ),
    action: (
      <div className="dial-ai-start">
        <button
          type="button"
          className="call-button"
          disabled={!!reason}
          onClick={start}
        >
          <Bot size={18} /> {starting ? "Starting…" : "Start AI call"}
        </button>
        <p
          className={`dial-ai-reason${reason && !starting ? " dial-ai-blocked" : ""}`}
          role="status"
        >
          {reason && !starting
            ? reason
            : hours?.localTime
              ? `Their time: ${hours.localTime}`
              : ""}
        </p>
        {error && (
          <p className="contact-form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    ),
  };
}
