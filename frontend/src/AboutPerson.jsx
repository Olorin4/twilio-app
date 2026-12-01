import React, { useEffect, useRef, useState } from "react";
import { History } from "lucide-react";
import { apiFetch } from "./api";
import { Script } from "./Leads";
import { callerIdNote } from "./leadCard.mjs";
import { findContact, latestAiCall } from "./aiCall.mjs";
import { CONTACT_TYPES, contactTypeBody } from "./contactType.mjs";
import {
  asOfLabel,
  dueLabel,
  emailRows,
  showable,
  stageLabel,
} from "./outreachView.mjs";

const MAX_NOTES = 2000;

const KIND = {
  agent_call: "AI agent",
  assist: "Live Assist",
  text: "Text",
};

// "Nov 21 · AI agent, outbound · Lead: wants a call back tomorrow"
function entryLine(entry) {
  const date = new Date(entry.at);
  const day = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
  const kind = KIND[entry.kind]
    ? [KIND[entry.kind], entry.kind !== "assist" && entry.direction]
        .filter(Boolean)
        .join(", ")
    : "";
  return [day, kind, entry.summary].filter(Boolean).join(" · ");
}

/* The outreach stage, next action, onboarding and email thread for the
number: the kept copy at once, then a fresh one. Owners only, and the
request is never made for anyone else. Email text is untrusted: it is shown
as plain text only. Nothing shows for an unknown or ambiguous number. */
function OutreachPart({ workspaceId, phone }) {
  const [data, setData] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const headers = { "X-Workspace-Id": workspaceId };
    const url = `/contacts/${encodeURIComponent(phone)}/outreach`;
    const read = async (query) => {
      const response = await apiFetch(url + query, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      return response.json();
    };
    const timer = setTimeout(async () => {
      let kept = null;
      try {
        kept = await read("");
        if (controller.signal.aborted) return;
        setData(kept);
      } catch {
        if (controller.signal.aborted) return;
      }
      setRefreshing(true);
      try {
        const fresh = await read("?fresh=1");
        if (!controller.signal.aborted) setData(fresh);
      } catch {
        // The kept copy stays, with its own "as of" time.
      }
      if (!controller.signal.aborted) setRefreshing(false);
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [workspaceId, phone, round]);

  const context = data?.context;
  if (!showable(context)) return null;
  const { opportunity, onboarding } = context;
  const rows = emailRows(context.emails);
  const asOf = asOfLabel(data.fetchedAt);
  const due = dueLabel(opportunity?.nextActionDueAt);
  return (
    <div className="about-outreach">
      <span className="about-label">Outreach</span>
      {opportunity?.stage && (
        <p>
          <strong>{stageLabel(opportunity.stage)}</strong>
          {opportunity.owner ? ` · ${opportunity.owner}` : ""}
        </p>
      )}
      {opportunity?.nextAction && (
        <p>
          Next: {opportunity.nextAction}
          {due ? ` · due ${due}` : ""}
        </p>
      )}
      {onboarding?.state && <p>Onboarding: {onboarding.state}</p>}
      {rows.map((row) => (
        <details key={row.key} className="about-email">
          <summary>
            {row.who} · {row.subject}
            {row.date ? ` · ${row.date}` : ""}
          </summary>
          <div className="about-email-text">{row.text}</div>
        </details>
      ))}
      <div className="about-actions">
        <small className="about-muted">
          {refreshing ? "Refreshing…" : asOf}
          {data.stale && !refreshing ? " · could not refresh" : ""}
        </small>
        <button
          type="button"
          className="button button-light"
          disabled={refreshing}
          onClick={() => setRound((n) => n + 1)}
        >
          Refresh
        </button>
      </div>
    </div>
  );
}

/* What the owner knows about the person on the drawer's number: the caller
notes (editable; agents read them), the latest history, and the latest AI
call's summary and script. Shown under the dial card in both modes, and
built to be reused elsewhere.

personaName is set in "AI calls" mode, where the notes go to that agent.
lead is the lead the drawer was opened from, preferred over the latest one
in leads. */
export default function AboutPerson({
  workspaceId,
  phone,
  showScript = true,
  isOwner = false,
  personaName,
  leads,
  lead,
  onHistory,
  onSaved,
}) {
  const [contact, setContact] = useState(undefined);
  const [entries, setEntries] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [notes, setNotes] = useState("");
  const [noteState, setNoteState] = useState({ saving: false, error: "" });
  // The text as typed, the text last saved, and a save asked for while one
  // was in flight: typing never waits for a save, and nothing typed is lost.
  const latestNotes = useRef("");
  const savedNotes = useRef("");
  const saving = useRef(false);
  const saveAgain = useRef(false);
  latestNotes.current = notes;
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", notes: "", contactType: "" });

  useEffect(() => {
    const controller = new AbortController();
    const headers = { "X-Workspace-Id": workspaceId };
    const read = async (url) => {
      const response = await apiFetch(url, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      return response.json();
    };
    // The number changes on every key while it is typed.
    const timer = setTimeout(async () => {
      try {
        const [contacts, timeline] = await Promise.all([
          read("/contacts"),
          read(`/contacts/${encodeURIComponent(phone)}/timeline?limit=3`),
        ]);
        if (controller.signal.aborted) return;
        const found = findContact(contacts, phone);
        setContact(found);
        setNotes(found?.notes || "");
        savedNotes.current = found?.notes || "";
        setEntries(timeline.entries || []);
      } catch {
        if (!controller.signal.aborted)
          setLoadError("Could not load what we know about this number.");
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [workspaceId, phone]);

  // contactType is sent only when the fields carry it: a PUT without the key
  // keeps the stored type, so the notes autosave never touches it.
  const save = async (fields) => {
    const response = await apiFetch(
      fields.id ? `/contacts/${fields.id}` : "/contacts",
      {
        method: fields.id ? "PUT" : "POST",
        headers: {
          "X-Workspace-Id": workspaceId,
          "Content-Type": "application/json",
        },
        // PUT replaces every field, and rejects a null one.
        body: JSON.stringify({
          name: fields.name || "",
          phone,
          company: fields.company || "",
          email: fields.email || "",
          notes: fields.notes || "",
          ...("contactType" in fields && {
            contactType: contactTypeBody(fields.contactType),
          }),
        }),
      },
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        data.error || "Could not save the note. Please try again.",
      );
    // notes is left alone: the owner may have typed on during the save.
    setContact(data);
    onSaved?.();
    return data;
  };

  const saveNotes = async () => {
    if (!contact) return;
    if (saving.current) {
      saveAgain.current = true;
      return;
    }
    const text = latestNotes.current;
    if (text === savedNotes.current) return;
    saving.current = true;
    setNoteState({ saving: true, error: "" });
    try {
      // The row carries contact_type, not contactType: the key is omitted.
      await save({ ...contact, notes: text });
      savedNotes.current = text;
      setNoteState({ saving: false, error: "" });
    } catch (err) {
      saveAgain.current = false;
      setNoteState({ saving: false, error: err.message });
    } finally {
      saving.current = false;
    }
    if (saveAgain.current) {
      saveAgain.current = false;
      saveNotes();
    }
  };

  const addNote = async (event) => {
    event.preventDefault();
    if (noteState.saving) return;
    setNoteState({ saving: true, error: "" });
    try {
      const created = await save({
        name: form.name.trim(),
        notes: form.notes,
        contactType: form.contactType,
      });
      setNotes(created.notes || "");
      savedNotes.current = created.notes || "";
      setAdding(false);
      setNoteState({ saving: false, error: "" });
    } catch (err) {
      setNoteState({ saving: false, error: err.message });
    }
  };

  const record = lead || latestAiCall(leads, phone);
  const speaker = record?.agentPersonaName;
  const callerId = record && callerIdNote(record);
  const loading = contact === undefined && !loadError;
  return (
    <section className="card about-person" aria-label="About this person">
      <h3>
        About {contact?.name || "this number"}
        {contact?.company && (
          <span className="about-sub"> · {contact.company}</span>
        )}
      </h3>
      {loadError && (
        <p className="contact-form-error" role="alert">
          {loadError}
        </p>
      )}
      {loading && <p className="about-muted">Loading…</p>}
      {contact && (
        <label className="about-notes">
          <span className="about-label">
            {personaName
              ? `Caller notes · ${personaName} gets these`
              : "Caller notes · yours, kept for every call"}
          </span>
          <textarea
            maxLength={MAX_NOTES}
            rows={3}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            onBlur={saveNotes}
            placeholder="What every call should know about them"
          />
          <small className="about-muted">
            {noteState.saving ? "Saving…" : "Saved when you click away."}
          </small>
        </label>
      )}
      {isOwner && <OutreachPart workspaceId={workspaceId} phone={phone} />}
      {entries?.length > 0 && (
        <>
          <span className="about-label">Latest</span>
          <ul className="about-latest">
            {entries.map((entry) => (
              <li key={`${entry.kind}-${entry.id}`}>{entryLine(entry)}</li>
            ))}
          </ul>
        </>
      )}
      {entries?.length === 0 && (
        <p className="about-muted">No history for this number</p>
      )}
      {contact === null &&
        (adding ? (
          <form className="about-add" onSubmit={addNote}>
            <label>
              Name
              <input
                required
                autoFocus
                maxLength={120}
                value={form.name}
                onChange={(event) =>
                  setForm({ ...form, name: event.target.value })
                }
                placeholder="Full name"
              />
            </label>
            <label>
              Type
              <select
                value={form.contactType}
                onChange={(event) =>
                  setForm({ ...form, contactType: event.target.value })
                }
              >
                {CONTACT_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Note
              <textarea
                maxLength={MAX_NOTES}
                rows={3}
                value={form.notes}
                onChange={(event) =>
                  setForm({ ...form, notes: event.target.value })
                }
                placeholder="What every call should know about them"
              />
            </label>
            <div className="about-actions">
              <button
                className="button button-green"
                disabled={noteState.saving || !form.name.trim()}
              >
                {noteState.saving ? "Saving…" : "Save note"}
              </button>
              <button
                type="button"
                className="button button-light"
                disabled={noteState.saving}
                onClick={() => setAdding(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="button button-light about-add-open"
            onClick={() => setAdding(true)}
          >
            Add a note
          </button>
        ))}
      {noteState.error && (
        <p className="contact-form-error" role="alert">
          {noteState.error}
        </p>
      )}
      {showScript && record && (
        // Open when the drawer came from this lead: it is the callback's
        // preparation.
        <details className="about-script" open={record === lead}>
          <summary>
            {speaker
              ? `Summary and script from ${speaker}'s call`
              : "Summary and script from the last AI call"}
          </summary>
          {record.callbackPromise && <p>Promised: {record.callbackPromise}</p>}
          {callerId && <p>{callerId}</p>}
          {record.summary && <p>{record.summary}</p>}
          <Script lead={record} fallback />
        </details>
      )}
      {onHistory && (
        <div className="about-actions">
          <button
            type="button"
            className="button button-light"
            onClick={() => onHistory(phone)}
          >
            <History size={14} /> Full timeline
          </button>
        </div>
      )}
    </section>
  );
}
