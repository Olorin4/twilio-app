jest.mock("../../src/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../../src/messageEvents", () => ({ publish: jest.fn() }));
jest.mock("../../src/receptionist/store", () => ({
  getOutboundCall: jest.fn(),
  findContact: jest.fn(),
  finishCall: jest.fn(),
  setAnsweredBy: jest.fn(),
}));
jest.mock("../../src/agentProfiles", () => ({ getProfile: jest.fn() }));
// The ended webhook's fallback uses the configured <Say> voice.
jest.mock("../../src/receptionist/config", () => ({
  ...jest.requireActual("../../src/receptionist/config"),
  sayOptions: () => ({ voice: "Polly.Joanna" }),
}));
jest.mock("../../src/providerContext", () => ({
  getProviderForWebhook: jest.fn(),
}));

const store = require("../../src/receptionist/store");
const { getProfile } = require("../../src/agentProfiles");
const { getProviderForWebhook } = require("../../src/providerContext");
const { publish } = require("../../src/messageEvents");
const tokens = require("../../src/receptionist/tokens");
const live = require("../../src/outbound/live");
const {
  outboundAnswer,
  outboundAmd,
  outboundEnded,
  outboundStatus,
} = require("../../src/outbound/webhooks");
const { relayTwiml } = require("../../src/receptionist/twiml");
const { getConfig } = require("../../src/receptionist/config");

const ws = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-0000000000ff";
const otherConnection = "00000000-0000-4000-8000-0000000000fe";
const connectionId = "00000000-0000-4000-8000-000000000002";
const profileId = "00000000-0000-4000-8000-0000000000b1";
const line = "+15550000001";
const person = "+14045550123";
// wasSeen outlives unregister, so each test gets its own call sid.
let counter = 0;
let sid;

const profile = {
  id: profileId,
  workspaceId: ws,
  kind: "dispatcher",
  personaName: "Jack",
  companyName: "Iron Wing Dispatching",
  greeting: "Thanks for calling Iron Wing Dispatching. This is Jack.",
  voice: null,
  enabled: true,
};
const openRow = () => ({
  call_sid: sid,
  workspace_id: ws,
  provider_connection_id: connectionId,
  direction: "outbound",
  from_number: person,
  agent_profile_id: profileId,
  brief: "Ask about the load to Dallas.",
  caller_notes_snapshot: "Prefers mornings.",
  ended_at: null,
});

function response() {
  return {
    type: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
    sendStatus: jest.fn().mockReturnThis(),
  };
}
const request = (body) => ({
  params: { connectionId },
  body: { CallSid: sid, From: line, To: person, ...body },
  providerConnection: { id: connectionId, workspaceId: ws },
});
const HANGUP =
  '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';

beforeEach(() => {
  jest.clearAllMocks();
  counter += 1;
  sid = `CA${String(counter).padStart(32, "0")}`;
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://example.test";
  jest.spyOn(console, "error").mockImplementation(() => {});
  store.getOutboundCall.mockResolvedValue(openRow());
  store.findContact.mockResolvedValue({ name: "Francisco", notes: "x" });
  store.finishCall.mockResolvedValue(null);
  store.setAnsweredBy.mockResolvedValue();
  getProfile.mockResolvedValue(profile);
  getProviderForWebhook.mockResolvedValue({
    id: connectionId,
    workspaceId: ws,
    phoneNumber: line,
    numberLabel: "Main",
  });
});
afterEach(() => {
  delete process.env.TWILIO_WEBHOOK_BASE_URL;
  live.unregister(sid);
  jest.restoreAllMocks();
});

describe("outboundAnswer", () => {
  test("answer returns relay TwiML without a greeting for an open outbound call", async () => {
    const res = response();
    await outboundAnswer(request(), res);
    expect(res.type).toHaveBeenCalledWith("text/xml");
    const xml = res.send.mock.calls[0][0];
    expect(xml).toContain("<ConversationRelay");
    expect(xml).not.toContain("welcomeGreeting");
    expect(xml).toContain(
      `url="wss://example.test/webhooks/${connectionId}/receptionist/ws"`,
    );
    // Its own ended webhook: the inbound one would ring or thank them.
    expect(xml).toContain(
      `action="https://example.test/webhooks/${connectionId}/receptionist/outbound/ended"`,
    );
    expect(store.getOutboundCall).toHaveBeenCalledWith(sid);
    expect(getProfile).toHaveBeenCalledWith(profileId);
    expect(store.findContact).toHaveBeenCalledWith(ws, person);
    // On an outbound call Twilio's From is the agent's own line.
    expect(getProviderForWebhook).toHaveBeenCalledWith(
      { id: connectionId, workspaceId: ws },
      line,
    );
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual({
      callSid: sid,
      workspaceId: ws,
      connectionId,
      from: person,
      agentProfileId: profileId,
      direction: "outbound",
      personName: "Francisco",
      personNumber: person,
      personZone: "America/New_York",
      lineLabel: "Main",
      lineNumber: line,
      callerNotes: "Prefers mornings.",
      brief: "Ask about the load to Dallas.",
      memory: "",
    });
  });

  test("answer passes the snapshot to the token context", async () => {
    store.getOutboundCall.mockResolvedValue({
      ...(await store.getOutboundCall()),
      memory_snapshot: "<history>x</history>",
    });
    const res = response();
    await outboundAnswer(request(), res);
    const token = /name="token" value="([^"]+)"/.exec(
      res.send.mock.calls[0][0],
    )[1];
    expect(tokens.consume(token, sid).memory).toBe("<history>x</history>");
  });

  test("an unknown person and an unlabelled line still connect", async () => {
    store.findContact.mockResolvedValue(null);
    store.getOutboundCall.mockResolvedValue({
      ...openRow(),
      brief: null,
      caller_notes_snapshot: null,
    });
    getProviderForWebhook.mockResolvedValue({
      id: connectionId,
      workspaceId: ws,
      phoneNumber: line,
      numberLabel: null,
    });
    const res = response();
    await outboundAnswer(request(), res);
    const xml = res.send.mock.calls[0][0];
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual(
      expect.objectContaining({
        personName: "",
        lineLabel: "",
        callerNotes: "",
        memory: "",
        brief: "",
      }),
    );
  });

  test("a failed contact or line lookup does not hang up on the person", async () => {
    store.findContact.mockRejectedValue(new Error("db down"));
    getProviderForWebhook.mockRejectedValue(new Error("no number"));
    const res = response();
    await outboundAnswer(request(), res);
    const xml = res.send.mock.calls[0][0];
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual(
      expect.objectContaining({
        personName: "",
        lineLabel: "",
        lineNumber: line,
      }),
    );
  });

  test("answer hangs up an unknown or inbound call", async () => {
    const cases = [
      // No row: calls.create succeeded but the insert has not (or never) run.
      () => store.getOutboundCall.mockResolvedValue(null),
      () =>
        store.getOutboundCall.mockResolvedValue({
          ...openRow(),
          direction: "inbound",
        }),
      () =>
        store.getOutboundCall.mockResolvedValue({
          ...openRow(),
          ended_at: new Date(),
        }),
      () =>
        store.getOutboundCall.mockResolvedValue({
          ...openRow(),
          workspace_id: other,
        }),
      // Placed through another connection of the same workspace.
      () =>
        store.getOutboundCall.mockResolvedValue({
          ...openRow(),
          provider_connection_id: otherConnection,
        }),
      () => getProfile.mockResolvedValue(null),
      () => getProfile.mockResolvedValue({ ...profile, workspaceId: other }),
      () => getProfile.mockRejectedValue(new Error("db down")),
      () => store.getOutboundCall.mockRejectedValue(new Error("db down")),
    ];
    for (const arrange of cases) {
      jest.clearAllMocks();
      store.getOutboundCall.mockResolvedValue(openRow());
      getProfile.mockResolvedValue(profile);
      arrange();
      const res = response();
      await outboundAnswer(request(), res);
      expect(res.type).toHaveBeenCalledWith("text/xml");
      expect(res.send).toHaveBeenCalledWith(HANGUP);
    }
    // A malformed CallSid is never looked up.
    jest.clearAllMocks();
    const res = response();
    await outboundAnswer(request({ CallSid: "nope" }), res);
    expect(res.send).toHaveBeenCalledWith(HANGUP);
    expect(store.getOutboundCall).not.toHaveBeenCalled();
  });
});

describe("outboundAmd", () => {
  test("amd forwards the verdict to the live session", async () => {
    const controls = { machineVerdict: jest.fn() };
    live.register(sid, controls);
    const res = response();
    await outboundAmd(request({ AnsweredBy: "machine_end_beep" }), res);
    expect(controls.machineVerdict).toHaveBeenCalledWith("machine_end_beep");
    expect(store.setAnsweredBy).toHaveBeenCalledWith(
      sid,
      "machine_end_beep",
      ws,
    );
    expect(res.sendStatus).toHaveBeenCalledWith(204);
  });

  test("amd for another workspace's or connection's call does nothing", async () => {
    const controls = { machineVerdict: jest.fn() };
    live.register(sid, controls);
    for (const row of [
      { ...openRow(), workspace_id: other },
      { ...openRow(), provider_connection_id: otherConnection },
    ]) {
      store.getOutboundCall.mockResolvedValueOnce(row);
      const res = response();
      await outboundAmd(request({ AnsweredBy: "machine_end_beep" }), res);
      expect(res.sendStatus).toHaveBeenCalledWith(204);
    }
    expect(controls.machineVerdict).not.toHaveBeenCalled();
    expect(store.setAnsweredBy).not.toHaveBeenCalled();
  });

  test("amd for a call with no session or row still answers 204", async () => {
    let res = response();
    await outboundAmd(request({ AnsweredBy: "human" }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect(store.setAnsweredBy).toHaveBeenCalledWith(sid, "human", ws);
    // No row yet (or ever): nothing to forward or record.
    store.setAnsweredBy.mockClear();
    store.getOutboundCall.mockResolvedValueOnce(null);
    res = response();
    await outboundAmd(request({ AnsweredBy: "human" }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect(store.setAnsweredBy).not.toHaveBeenCalled();
    // A failing write is logged, not thrown.
    store.setAnsweredBy.mockRejectedValue(new Error("db down"));
    res = response();
    await outboundAmd(request({ AnsweredBy: "human" }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
  });

  test("amd ignores a malformed verdict or call sid", async () => {
    const controls = { machineVerdict: jest.fn() };
    live.register(sid, controls);
    let res = response();
    await outboundAmd(request({ AnsweredBy: "<script>" }), res);
    res = response();
    await outboundAmd(request({ CallSid: "nope", AnsweredBy: "human" }), res);
    expect(res.sendStatus).toHaveBeenCalledWith(204);
    expect(controls.machineVerdict).not.toHaveBeenCalled();
    expect(store.setAnsweredBy).not.toHaveBeenCalled();
  });
});

describe("outboundEnded", () => {
  test("a session that ended normally is hung up", () => {
    for (const SessionStatus of ["ended", "completed"]) {
      const res = response();
      outboundEnded(request({ SessionStatus }), res);
      expect(res.type).toHaveBeenCalledWith("text/xml");
      expect(res.send).toHaveBeenCalledWith(HANGUP);
    }
  });

  test("a failed session speaks the outbound fallback line and hangs up", () => {
    for (const SessionStatus of ["failed", undefined]) {
      const res = response();
      outboundEnded(request({ SessionStatus, ErrorCode: "64101" }), res);
      expect(res.send).toHaveBeenCalledWith(
        '<?xml version="1.0" encoding="UTF-8"?><Response>' +
          '<Say voice="Polly.Joanna">' +
          "I'm sorry, I'm having trouble on my end. We'll be in touch. Goodbye." +
          "</Say><Hangup/></Response>",
      );
    }
    // Never the inbound copy, never a ring.
    expect(getProviderForWebhook).not.toHaveBeenCalled();
  });

  test("inbound relay TwiML keeps the inbound ended action", () => {
    const xml = relayTwiml({
      token: "t",
      connectionId,
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile,
    });
    expect(xml).toContain(
      `action="https://example.test/webhooks/${connectionId}/receptionist/ended"`,
    );
    expect(xml).toContain(`welcomeGreeting="${profile.greeting}"`);
  });
});

describe("outboundStatus", () => {
  test("no-answer status records no_answer", async () => {
    for (const status of ["no-answer", "busy", "canceled"]) {
      jest.clearAllMocks();
      const res = response();
      await outboundStatus(request({ CallStatus: status }), res);
      expect(store.finishCall).toHaveBeenCalledWith(sid, {
        outcome: "no_answer",
      });
      expect(publish).toHaveBeenCalled();
      expect(res.sendStatus).toHaveBeenCalledWith(204);
    }
  });

  test("failed status records failed", async () => {
    const res = response();
    await outboundStatus(request({ CallStatus: "failed" }), res);
    expect(store.finishCall).toHaveBeenCalledWith(sid, { outcome: "failed" });
    expect(publish).toHaveBeenCalled();
    expect(res.sendStatus).toHaveBeenCalledWith(204);
  });

  test("closes an orphaned outbound call as failed only when no session ran", async () => {
    let res = response();
    await outboundStatus(request({ CallStatus: "completed" }), res);
    expect(store.finishCall).toHaveBeenCalledWith(sid, { outcome: "failed" });
    expect(res.sendStatus).toHaveBeenCalledWith(204);

    // A session ran: its own after-call step closes the row.
    jest.clearAllMocks();
    live.register(sid, {});
    live.unregister(sid);
    expect(live.wasSeen(sid)).toBe(true);
    res = response();
    await outboundStatus(request({ CallStatus: "completed" }), res);
    expect(store.finishCall).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalled();
    expect(res.sendStatus).toHaveBeenCalledWith(204);
  });

  test("a missing, inbound or foreign row is left alone and still answers 204", async () => {
    for (const row of [
      null,
      { ...openRow(), direction: "inbound" },
      { ...openRow(), workspace_id: other },
      { ...openRow(), provider_connection_id: otherConnection },
    ]) {
      jest.clearAllMocks();
      store.getOutboundCall.mockResolvedValue(row);
      const res = response();
      await outboundStatus(request({ CallStatus: "no-answer" }), res);
      expect(store.finishCall).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalled();
      expect(res.sendStatus).toHaveBeenCalledWith(204);
    }
  });

  test("other statuses change nothing, and a failing write is logged", async () => {
    let res = response();
    await outboundStatus(request({ CallStatus: "ringing" }), res);
    expect(store.finishCall).not.toHaveBeenCalled();
    expect(res.sendStatus).toHaveBeenCalledWith(204);

    store.finishCall.mockRejectedValue(new Error("db down"));
    res = response();
    await outboundStatus(request({ CallStatus: "busy" }), res);
    expect(console.error).toHaveBeenCalled();
    expect(res.sendStatus).toHaveBeenCalledWith(503);
  });
});
