import React, { useEffect, useState } from "react";
import { apiFetch } from "./api";
import { readEvents } from "./CallAssist";
import { elapsed, liveRowLabel } from "./liveCalls.mjs";

const scope = (workspaceId) => ({ "X-Workspace-Id": workspaceId });

/* Every live AI call on the lines this user can see: the list from
GET /ai-calls/live, then each full list the event stream sends. Reconnects
when the stream drops, keeping the last list on screen meanwhile. */
function useLiveCalls(workspaceId) {
  const [calls, setCalls] = useState([]);
  useEffect(() => {
    setCalls([]);
    const controller = new AbortController();
    const options = { headers: scope(workspaceId), signal: controller.signal };
    let retry;
    const receive = (list) => {
      if (!controller.signal.aborted && Array.isArray(list)) setCalls(list);
      return false;
    };
    async function connect() {
      try {
        const response = await apiFetch("/ai-calls/live", options);
        if (!response.ok) throw new Error();
        receive(await response.json());
        const events = await apiFetch("/ai-calls/live/events", options);
        await readEvents(events, receive);
      } catch {
        // Keep the last list on screen while reconnecting.
      }
      if (!controller.signal.aborted) retry = setTimeout(connect, 1200);
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [workspaceId]);
  return calls;
}

/* The "Live now" strip: one button per live AI call, inbound or outbound.
Picking one hands it to onOpen in the shape the live view takes. Nothing is
rendered while no call is live. */
export default function LiveNow({ workspaceId, onOpen }) {
  const calls = useLiveCalls(workspaceId);
  const [now, setNow] = useState(Date.now());
  const any = calls.length > 0;
  useEffect(() => {
    if (!any) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [any]);
  if (!any) return null;
  return (
    <section className="card live-now" aria-label="Live now">
      <h3 className="live-now-title">
        <span className="live-dot" /> Live now
      </h3>
      <ul>
        {calls.map((call) => {
          const row = liveRowLabel(call);
          return (
            <li key={call.callSid}>
              <button
                type="button"
                className="live-now-row"
                onClick={() =>
                  onOpen({
                    workspaceId,
                    callSid: call.callSid,
                    personaName: call.personaName,
                    brief: "",
                    to: call.other,
                    direction: call.direction,
                  })
                }
              >
                <span aria-hidden="true">{row.arrow}</span>
                <span className="live-now-who">
                  <strong>{row.agent}</strong> · {row.person}
                </span>
                <span className="about-muted">
                  {row.line} · {elapsed(call.startedAt, now)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
