/* Pure helpers for the "Live now" strip in the phone drawer. Kept free of
React so tests can load them directly. */
import { clock, spaced } from "./aiCall.mjs";

// One row: ↙ inbound or ↗ outbound, the agent, who is on the call, and the
// line it runs on.
export function liveRowLabel(call) {
  return {
    arrow: call.direction === "inbound" ? "↙" : "↗",
    agent: call.personaName,
    person: call.personName || call.other,
    line: spaced(call.line),
  };
}

// "2:14" since startedAt (an ISO string or a time in ms).
export function elapsed(startedAt, now) {
  const started = new Date(startedAt).getTime();
  return clock((now - started) / 1000).replace(/^0/, "");
}
