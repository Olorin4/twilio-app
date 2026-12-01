jest.mock("../../src/db", () => ({ query: jest.fn() }));
jest.mock("../../src/messageEvents", () => ({ publish: jest.fn() }));
jest.mock("../../src/receptionist/store", () => ({
  listAgentNumbers: jest.fn(),
  hasOpenOutboundCall: jest.fn(),
  countAgentCalls: jest.fn(),
  findContact: jest.fn(),
  countContacts: jest.fn(),
  startOutboundCall: jest.fn(),
  getAiCall: jest.fn(),
  addOwnerNote: jest.fn(),
  numberOfConnection: jest.fn(),
  callLine: jest.fn(),
  listOpenOutboundCalls: jest.fn(),
}));
jest.mock("../../src/visibility", () => ({
  ...jest.requireActual("../../src/visibility"),
  lineScope: jest.fn(),
}));
jest.mock("../../src/agentProfiles", () => ({
  listProfiles: jest.fn(),
  getProfile: jest.fn(),
}));
jest.mock("../../src/memory/outreachContext", () => ({
  getOutreachContext: jest.fn(),
}));
jest.mock("../../src/memory/buildMemory", () => ({ buildMemory: jest.fn() }));
jest.mock("../../src/providerContext", () => ({ getProvider: jest.fn() }));
jest.mock("../../src/outbound/quietHours", () => ({ callWindow: jest.fn() }));
const http = require("http");
const express = require("express");
const store = require("../../src/receptionist/store");
const { listProfiles, getProfile } = require("../../src/agentProfiles");
const { getProvider } = require("../../src/providerContext");
const { getOutreachContext } = require("../../src/memory/outreachContext");
const { buildMemory } = require("../../src/memory/buildMemory");
const { callWindow } = require("../../src/outbound/quietHours");
const { lineScope } = require("../../src/visibility");
const live = require("../../src/outbound/live");
const { publish } = require("../../src/messageEvents");
const routes = require("../../src/outbound/routes");
const { listenTickets } = require("../../src/listen/tickets");

const ws = "00000000-0000-4000-8000-000000000001";
const profileId = "00000000-0000-4000-8000-0000000000b1";
const numberId = "00000000-0000-4000-8000-0000000000c1";
// wasSeen outlives unregister, so each test gets its own call sid.
let counter = 0;
let sid;
const to = "+14045550123";
const hiddenLine = "+14045550999";
const memberLine = "+14045550000";
const owner = { id: "00000000-0000-4000-8000-0000000000a1", role: "owner" };
let user = owner;
let server;
let origin;
let create;
let update;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.workspace = { id: ws };
    req.user = user;
    next();
  });
  app.use("/ai-calls", routes);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

const profile = {
  id: profileId,
  enabled: true,
  personaName: "Jack",
  outboundInstructions: "Follow up.",
  dailyLimit: 3,
  workspaceId: ws,
};

beforeEach(() => {
  jest.clearAllMocks();
  counter += 1;
  sid = `CA${String(counter).padStart(32, "0")}`;
  user = owner;
  process.env.OUTBOUND_AI_ENABLED = "true";
  delete process.env.OUTBOUND_AI_TEST_CALLERS;
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://example.test/";
  callWindow.mockReturnValue({ allowed: true, zone: "z", localTime: "t" });
  listProfiles.mockResolvedValue([profile]);
  getProfile.mockResolvedValue(profile);
  store.listAgentNumbers.mockResolvedValue([
    {
      number_id: numberId,
      phone_number: "+14045550000",
      label: "Main",
      agent_profile_id: profileId,
    },
  ]);
  delete process.env.MEMORY_ENABLED;
  store.countContacts.mockResolvedValue(1);
  getOutreachContext.mockResolvedValue({ context: null });
  buildMemory.mockResolvedValue("");
  store.startOutboundCall.mockResolvedValue();
  store.hasOpenOutboundCall.mockResolvedValue(false);
  store.countAgentCalls.mockResolvedValue(0);
  store.findContact.mockResolvedValue({ name: "Sam", notes: "likes email" });
  create = jest.fn().mockResolvedValue({ sid });
  update = jest.fn().mockResolvedValue({});
  getProvider.mockResolvedValue({
    id: "conn-1",
    numberId,
    phoneNumber: "+14045550000",
    client: {
      calls: Object.assign(
        jest.fn(() => ({ update })),
        { create },
      ),
    },
  });
  // Owners see every line except the hidden one; the call has no line yet.
  lineScope.mockImplementation(async (u) =>
    u.role === "owner"
      ? { all: true, hidden: [hiddenLine], visible: [] }
      : { all: false, hidden: [], visible: [memberLine] },
  );
  store.callLine.mockResolvedValue(null);
  store.getAiCall.mockResolvedValue({
    call_sid: sid,
    workspace_id: ws,
    direction: "outbound",
    from_number: to,
    provider_connection_id: "conn-1",
    started_at: "2026-11-30T15:00:00.000Z",
    ended_at: null,
    brief: "b",
  });
  store.numberOfConnection.mockResolvedValue(numberId);
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  live.unregister(sid);
});

const post = (path, body) =>
  fetch(origin + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const place = (extra = {}) =>
  post("/ai-calls", {
    agentProfileId: profileId,
    numberId,
    to,
    brief: "Hi",
    ...extra,
  });

test("places a call from the agent's line with machine detection", async () => {
  const res = await place();
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ callSid: sid });
  const base = "https://example.test/webhooks/conn-1/receptionist/outbound";
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      from: "+14045550000",
      to,
      machineDetection: "DetectMessageEnd",
      asyncAmd: "true",
      url: `${base}/answer`,
      statusCallback: `${base}/status`,
      statusCallbackEvent: ["completed"],
      asyncAmdStatusCallback: `${base}/amd`,
      timeout: 25,
    }),
  );
  expect(store.startOutboundCall).toHaveBeenCalledWith(
    expect.objectContaining({
      callSid: sid,
      to,
      callerNotesSnapshot: "likes email",
      placedBy: owner.id,
      // The placing line, so the call follows its visibility before
      // reconciliation brings the call_logs row.
      lineNumber: "+14045550000",
    }),
  );
  expect(publish).toHaveBeenCalled();
});

test("refuses when switched off", async () => {
  process.env.OUTBOUND_AI_ENABLED = "false";
  const res = await place();
  expect(res.status).toBe(503);
  expect(create).not.toHaveBeenCalled();
});

test("refuses outside quiet hours", async () => {
  callWindow.mockReturnValue({ allowed: false, reason: "Too late." });
  const res = await place();
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe("Too late.");
  expect(create).not.toHaveBeenCalled();
});

test("refuses a number not on the test list", async () => {
  process.env.OUTBOUND_AI_TEST_CALLERS = "+14045559999";
  const res = await place();
  expect(res.status).toBe(403);
  expect(create).not.toHaveBeenCalled();
});

test("refuses a second open AI call to the same number", async () => {
  store.hasOpenOutboundCall.mockResolvedValue(true);
  const res = await place();
  expect(res.status).toBe(409);
  expect(create).not.toHaveBeenCalled();
});

test("refuses a profile without outbound instructions", async () => {
  listProfiles.mockResolvedValue([{ ...profile, outboundInstructions: " " }]);
  const res = await place();
  expect(res.status).toBe(400);
  expect((await res.json()).error).toBe("Choose an agent.");
  expect(create).not.toHaveBeenCalled();
});

test("refuses past the daily limit", async () => {
  store.countAgentCalls.mockResolvedValue(3);
  const res = await place();
  expect(res.status).toBe(409);
  expect(create).not.toHaveBeenCalled();
});

test("lists agents once per AI line", async () => {
  const res = await fetch(origin + "/ai-calls/agents");
  expect(await res.json()).toEqual([
    {
      agentProfileId: profileId,
      numberId,
      personaName: "Jack",
      lineLabel: "Main",
      phoneNumber: "+14045550000",
    },
  ]);
});

test("members cannot place a call or list agents: 403", async () => {
  user = { id: "m", role: "member" };
  expect((await place()).status).toBe(403);
  expect((await fetch(origin + "/ai-calls/agents")).status).toBe(403);
  expect(create).not.toHaveBeenCalled();
});

test("lists this workspace's open AI calls for the drawer to reattach", async () => {
  store.listOpenOutboundCalls.mockResolvedValue([
    {
      call_sid: sid,
      from_number: to,
      person_name: "Sam",
      brief: "b",
      agent_profile_id: profileId,
      persona_name: "Jack",
      started_at: "2026-11-30T15:00:00.000Z",
    },
  ]);
  const res = await fetch(origin + "/ai-calls/open");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual([
    {
      callSid: sid,
      to,
      personName: "Sam",
      brief: "b",
      agentProfileId: profileId,
      personaName: "Jack",
      startedAt: "2026-11-30T15:00:00.000Z",
    },
  ]);
  expect(store.listOpenOutboundCalls).toHaveBeenCalledWith(ws);
  expect(store.getAiCall).not.toHaveBeenCalled();
});

test("a member can't list open AI calls", async () => {
  user = { id: "m", role: "member" };
  expect((await fetch(origin + "/ai-calls/open")).status).toBe(403);
  expect(store.listOpenOutboundCalls).not.toHaveBeenCalled();
});

test("rejects a note before the call connects", async () => {
  const res = await post(`/ai-calls/${sid}/notes`, { text: "hello" });
  expect(res.status).toBe(409);
  expect((await res.json()).error).toBe("The call hasn't connected yet.");
});

test("sends a note to the live session", async () => {
  const ownerNote = jest.fn();
  live.register(sid, { ownerNote, endByOwner: jest.fn() });
  const res = await post(`/ai-calls/${sid}/notes`, { text: "ask about rates" });
  expect(res.status).toBe(204);
  expect(ownerNote).toHaveBeenCalledWith("ask about rates");
  expect(store.addOwnerNote).toHaveBeenCalledWith(
    sid,
    expect.objectContaining({ text: "ask about rates", by: owner.id }),
  );
});

test("end while ringing cancels the call", async () => {
  update.mockResolvedValue({ status: "canceled" });
  const res = await post(`/ai-calls/${sid}/end`, {});
  expect(res.status).toBe(204);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ status: "canceled" });
});

// Answered, but its session has not registered yet: cancelling a call in
// progress does nothing, and Twilio answers with the call as it is.
test("end just after the answer hangs up the call in progress", async () => {
  update
    .mockResolvedValueOnce({ status: "in-progress" })
    .mockResolvedValueOnce({ status: "completed" });
  const res = await post(`/ai-calls/${sid}/end`, {});
  expect(res.status).toBe(204);
  expect(update.mock.calls).toEqual([
    [{ status: "canceled" }],
    [{ status: "completed" }],
  ]);
});

test("end of a call that already finished at Twilio sends nothing more", async () => {
  update.mockResolvedValue({ status: "no-answer" });
  expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(204);
  expect(update).toHaveBeenCalledTimes(1);
});

test("end while live hangs up through the session", async () => {
  const endByOwner = jest.fn();
  live.register(sid, { ownerNote: jest.fn(), endByOwner });
  expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(204);
  expect(endByOwner).toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test("snapshot reports ringing, then live", async () => {
  let body = await (await fetch(origin + `/ai-calls/${sid}`)).json();
  expect(body).toMatchObject({ status: "ringing", personName: "Sam", to });
  live.register(sid, { ownerNote: jest.fn(), endByOwner: jest.fn() });
  body = await (await fetch(origin + `/ai-calls/${sid}`)).json();
  expect(body.status).toBe("live");
});

test("snapshot of another workspace's call is 404", async () => {
  store.getAiCall.mockResolvedValue({
    call_sid: sid,
    direction: "outbound",
    workspace_id: "00000000-0000-4000-8000-0000000000ff",
  });
  expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(404);
  expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(404);
});

test("events stream removes its listener when the request closes", async () => {
  const before = live.events.listenerCount(sid);
  const controller = new AbortController();
  const res = await fetch(origin + `/ai-calls/${sid}/events`, {
    signal: controller.signal,
  });
  const reader = res.body.getReader();
  const { value } = await reader.read();
  expect(Buffer.from(value).toString()).toContain('"status":"ringing"');
  expect(live.events.listenerCount(sid)).toBe(before + 1);
  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(live.events.listenerCount(sid)).toBe(before);
});

test("a call that finished but is not yet closed reads as ended", async () => {
  live.register(sid, { ownerNote: jest.fn(), endByOwner: jest.fn() });
  live.unregister(sid);
  const body = await (await fetch(origin + `/ai-calls/${sid}`)).json();
  expect(body.status).toBe("ended");
  const note = await post(`/ai-calls/${sid}/notes`, { text: "late" });
  expect(note.status).toBe(409);
  expect((await note.json()).error).toBe("The call has ended.");
  expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(204);
  expect(update).not.toHaveBeenCalled();
});

test("cancels the call when it cannot be recorded", async () => {
  store.startOutboundCall.mockRejectedValue(new Error("db down"));
  const res = await place();
  expect(res.status).toBe(500);
  expect(update).toHaveBeenCalledWith({ status: "canceled" });
  expect(console.error).toHaveBeenCalledWith(
    expect.stringContaining(sid),
    expect.anything(),
  );
});

test("two concurrent submits dial once", async () => {
  let release;
  create.mockImplementation(
    () => new Promise((resolve) => (release = () => resolve({ sid }))),
  );
  const first = place();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await place();
  expect(second.status).toBe(409);
  release();
  expect((await first).status).toBe(201);
  expect(create).toHaveBeenCalledTimes(1);
  // The key is released afterwards.
  create.mockResolvedValue({ sid });
  expect((await place()).status).toBe(201);
});

test("a Twilio refusal reaches the owner as 502 with its reason", async () => {
  create.mockRejectedValue(
    Object.assign(new Error("Number is blocked"), { code: 21215, status: 400 }),
  );
  const res = await place();
  expect(res.status).toBe(502);
  expect((await res.json()).error).toBe(
    "Twilio refused the call (code 21215): Number is blocked",
  );
  expect(store.startOutboundCall).not.toHaveBeenCalled();
});

describe("memory", () => {
  const started = () => store.startOutboundCall.mock.calls[0][0];

  test("builds memory and stores the snapshot", async () => {
    process.env.MEMORY_ENABLED = "true";
    const outreach = { context: { found: true }, stale: false };
    getOutreachContext.mockResolvedValue(outreach);
    buildMemory.mockResolvedValue("<history>x</history>");
    expect((await place()).status).toBe(201);
    expect(getOutreachContext).toHaveBeenCalledWith(ws, to, {
      fresh: true,
      timeoutMs: 6000,
    });
    expect(buildMemory).toHaveBeenCalledWith({
      workspaceId: ws,
      phone: to,
      outreach,
      timeZone: expect.any(String),
    });
    expect(started().memorySnapshot).toBe("<history>x</history>");
  });

  test("starts the call with the kept copy when outreach times out", async () => {
    process.env.MEMORY_ENABLED = "true";
    const kept = { context: { found: true }, stale: true };
    getOutreachContext.mockResolvedValue(kept);
    buildMemory.mockResolvedValue("<history>kept</history>");
    expect((await place()).status).toBe(201);
    expect(buildMemory.mock.calls[0][0].outreach).toBe(kept);
    expect(started().memorySnapshot).toBe("<history>kept</history>");
  });

  test("a failing build still starts the call with an empty snapshot", async () => {
    process.env.MEMORY_ENABLED = "true";
    getOutreachContext.mockRejectedValue(new Error("boom"));
    expect((await place()).status).toBe(201);
    expect(started().memorySnapshot).toBe("");
  });

  test("memory disabled -> no outreach call, empty snapshot", async () => {
    expect((await place()).status).toBe(201);
    expect(getOutreachContext).not.toHaveBeenCalled();
    expect(buildMemory).not.toHaveBeenCalled();
    expect(started().memorySnapshot).toBe("");
  });

  test("a failed check builds no memory", async () => {
    process.env.MEMORY_ENABLED = "true";
    store.hasOpenOutboundCall.mockResolvedValue(true);
    expect((await place()).status).toBe(409);
    expect(getOutreachContext).not.toHaveBeenCalled();
  });

  test("caller notes are kept only when exactly one contact has the number", async () => {
    await place();
    expect(started().callerNotesSnapshot).toBe("likes email");
    store.startOutboundCall.mockClear();
    store.countContacts.mockResolvedValue(2);
    await place();
    expect(started().callerNotesSnapshot).toBe("");
    expect(store.countContacts).toHaveBeenCalledWith(ws, to);
  });
});

describe("live list and access by line visibility", () => {
  const sidOf = (n) => `CA${String(n).padStart(32, "0")}`;
  const other = "+15551230009";
  const meta = (extra = {}) => ({
    workspaceId: ws,
    direction: "inbound",
    personaName: "Jack",
    line: memberLine,
    other,
    startedAt: "2026-11-30T15:00:00.000Z",
    ...extra,
  });
  const registered = [];
  const reg = (id, m, controls = {}) => {
    registered.push(id);
    live.register(id, controls, m);
  };
  afterEach(() => registered.splice(0).forEach((id) => live.unregister(id)));
  const get = async (path) => (await fetch(origin + path)).json();

  test("GET /live lists an inbound and an outbound call the owner can see, newest first", async () => {
    reg(
      sidOf(901),
      meta({ direction: "inbound", startedAt: "2026-11-30T15:00:00.000Z" }),
    );
    reg(
      sidOf(902),
      meta({
        direction: "outbound",
        other: to,
        startedAt: "2026-11-30T15:05:00.000Z",
      }),
    );
    const body = await get("/ai-calls/live");
    expect(body).toEqual([
      {
        callSid: sidOf(902),
        direction: "outbound",
        personaName: "Jack",
        line: memberLine,
        other: to,
        personName: "Sam",
        startedAt: "2026-11-30T15:05:00.000Z",
      },
      {
        callSid: sidOf(901),
        direction: "inbound",
        personaName: "Jack",
        line: memberLine,
        other,
        personName: "Sam",
        startedAt: "2026-11-30T15:00:00.000Z",
      },
    ]);
    expect(store.findContact).toHaveBeenCalledWith(ws, other);
  });

  test("GET /live hides a call on a line hidden from the owner", async () => {
    reg(sidOf(903), meta({ line: hiddenLine }));
    reg(sidOf(904), meta());
    const body = await get("/ai-calls/live");
    expect(body.map((c) => c.callSid)).toEqual([sidOf(904)]);
  });

  test("a member sees only calls on lines visible to them", async () => {
    user = { id: "m", role: "member" };
    reg(sidOf(905), meta({ line: "+14045550777" }));
    reg(sidOf(906), meta());
    const body = await get("/ai-calls/live");
    expect(body.map((c) => c.callSid)).toEqual([sidOf(906)]);
  });

  test("GET /live leaves out another workspace's calls and a null personName stays null", async () => {
    store.findContact.mockResolvedValue(null);
    reg(sidOf(907), meta({ workspaceId: "other-ws" }));
    reg(sidOf(908), meta());
    const body = await get("/ai-calls/live");
    expect(body).toHaveLength(1);
    expect(body[0].personName).toBeNull();
  });

  test("a call with no known line is shown to an owner, never to a member", async () => {
    reg(sidOf(909), meta({ line: undefined }));
    expect((await get("/ai-calls/live")).map((c) => c.callSid)).toEqual([
      sidOf(909),
    ]);
    user = { id: "m", role: "member" };
    expect(await get("/ai-calls/live")).toEqual([]);
  });

  test("GET /live/events streams the list", async () => {
    reg(sidOf(910), meta());
    const controller = new AbortController();
    const res = await fetch(origin + "/ai-calls/live/events", {
      signal: controller.signal,
    });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const { value } = await res.body.getReader().read();
    expect(Buffer.from(value).toString()).toContain(sidOf(910));
    const before = live.events.listenerCount("change");
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(live.events.listenerCount("change")).toBe(before - 1);
  });

  test("a 5 s tick that lands during a change-triggered refresh still reloads the scope", async () => {
    user = { id: "m", role: "member" };
    reg(sidOf(911), meta());
    jest.useFakeTimers({
      doNotFake: [
        "setTimeout",
        "setImmediate",
        "nextTick",
        "queueMicrotask",
        "Date",
      ],
    });
    const controller = new AbortController();
    try {
      const res = await fetch(origin + "/ai-calls/live/events", {
        signal: controller.signal,
      });
      const reader = res.body.getReader();
      const read = async () =>
        Buffer.from((await reader.read()).value).toString();
      expect(await read()).toContain(sidOf(911));
      // A change starts a refresh that waits on the contact lookup.
      let release;
      store.findContact.mockImplementationOnce(
        () => new Promise((resolve) => (release = () => resolve(null))),
      );
      live.events.emit("change", sidOf(911));
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The member loses the line, then the tick lands mid-refresh.
      lineScope.mockResolvedValue({ all: false, hidden: [], visible: [] });
      jest.advanceTimersByTime(5000);
      release();
      // The in-flight refresh may write first; the list must end up empty.
      expect(await read()).toContain("data: []\n\n");
    } finally {
      controller.abort();
      jest.useRealTimers();
    }
  });

  const inboundRow = (extra = {}) => ({
    call_sid: sid,
    workspace_id: ws,
    direction: "inbound",
    from_number: other,
    started_at: "2026-11-30T15:00:00.000Z",
    ended_at: null,
    ...extra,
  });

  test("GET /:callSid of an inbound call on an invisible line is 404 for a member", async () => {
    user = { id: "m", role: "member" };
    store.getAiCall.mockResolvedValue(inboundRow());
    store.callLine.mockResolvedValue("+14045550777");
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(404);
    expect((await fetch(origin + `/ai-calls/${sid}/events`)).status).toBe(404);
    expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(404);
    expect((await post(`/ai-calls/${sid}/notes`, { text: "x" })).status).toBe(
      404,
    );
  });

  test("a member reads an inbound call on a visible line, from the registry or call_logs", async () => {
    user = { id: "m", role: "member" };
    store.getAiCall.mockResolvedValue(inboundRow());
    reg(sid, meta());
    const body = await get(`/ai-calls/${sid}`);
    expect(body).toMatchObject({
      direction: "inbound",
      status: "live",
      to: other,
      canListen: false,
    });
  });

  test("a member still reads an inbound call just ended, before call_logs has it", async () => {
    user = { id: "m", role: "member" };
    store.getAiCall.mockResolvedValue(inboundRow());
    reg(sid, meta());
    live.publishTranscript(sid, [{ role: "agent", text: "Bye" }]);
    live.unregister(sid);
    // No line_number on an inbound row, and no call_logs row yet.
    store.callLine.mockResolvedValue(null);
    const res = await fetch(origin + `/ai-calls/${sid}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "ended",
      transcript: [{ role: "agent", text: "Bye" }],
    });
    expect((await post(`/ai-calls/${sid}/notes`, { text: "x" })).status).toBe(
      409,
    );
  });

  test("a member reads an inbound call that never registered by its call_logs line", async () => {
    user = { id: "m", role: "member" };
    store.getAiCall.mockResolvedValue(inboundRow());
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(404);
    store.callLine.mockResolvedValue(memberLine);
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(200);
    expect(store.callLine).toHaveBeenCalledWith(sid, ws, "inbound");
  });

  test("an outbound call is judged by its line_number, and unknown lines are owners-only", async () => {
    user = { id: "m", role: "member" };
    store.getAiCall.mockResolvedValue({
      ...inboundRow(),
      direction: "outbound",
      line_number: memberLine,
    });
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(200);
    store.getAiCall.mockResolvedValue({
      ...inboundRow(),
      direction: "outbound",
      line_number: null,
    });
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(404);
    user = owner;
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(200);
    store.getAiCall.mockResolvedValue({
      ...inboundRow(),
      direction: "outbound",
      line_number: hiddenLine,
    });
    expect((await fetch(origin + `/ai-calls/${sid}`)).status).toBe(404);
  });

  test("POST /:callSid/notes on an inbound live call calls controls.ownerNote and store.addOwnerNote", async () => {
    store.getAiCall.mockResolvedValue(inboundRow());
    const ownerNote = jest.fn();
    reg(sid, meta(), { ownerNote, endByOwner: jest.fn() });
    const res = await post(`/ai-calls/${sid}/notes`, { text: "ask for MC" });
    expect(res.status).toBe(204);
    expect(ownerNote).toHaveBeenCalledWith("ask for MC");
    expect(store.addOwnerNote).toHaveBeenCalledWith(
      sid,
      expect.objectContaining({ text: "ask for MC", by: owner.id }),
    );
  });

  test("POST /:callSid/end on an inbound live call calls controls.endByOwner", async () => {
    store.getAiCall.mockResolvedValue(inboundRow());
    const endByOwner = jest.fn();
    reg(sid, meta(), { ownerNote: jest.fn(), endByOwner });
    expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(204);
    expect(endByOwner).toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  test("POST /:callSid/end on an inbound call with no live session never touches the Twilio call: 409", async () => {
    store.getAiCall.mockResolvedValue(inboundRow());
    expect((await post(`/ai-calls/${sid}/end`, {})).status).toBe(409);
    expect(update).not.toHaveBeenCalled();
  });

  test("members cannot POST / (place a call): 403", async () => {
    user = { id: "m", role: "member" };
    expect((await place()).status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  test("the snapshot says canListen only for an owner with LISTEN_ENABLED", async () => {
    store.getAiCall.mockResolvedValue(inboundRow());
    reg(sid, meta());
    delete process.env.LISTEN_ENABLED;
    expect(await get(`/ai-calls/${sid}`)).toMatchObject({
      canListen: false,
      listenEnabled: false,
    });
    process.env.LISTEN_ENABLED = "true";
    try {
      expect(await get(`/ai-calls/${sid}`)).toMatchObject({
        canListen: true,
        listenEnabled: true,
      });
      user = { id: "m", role: "member" };
      expect(await get(`/ai-calls/${sid}`)).toMatchObject({
        canListen: false,
        listenEnabled: true,
      });
    } finally {
      delete process.env.LISTEN_ENABLED;
    }
  });

  describe("POST /:callSid/listen", () => {
    beforeEach(() => {
      process.env.LISTEN_ENABLED = "true";
      store.getAiCall.mockResolvedValue(inboundRow());
    });
    afterEach(() => delete process.env.LISTEN_ENABLED);

    test("POST /:callSid/listen is 404 while LISTEN_ENABLED is off", async () => {
      delete process.env.LISTEN_ENABLED;
      reg(sid, meta());
      expect((await post(`/ai-calls/${sid}/listen`, {})).status).toBe(404);
      // Even for a member: the switch is checked first.
      user = { id: "m", role: "member" };
      expect((await post(`/ai-calls/${sid}/listen`, {})).status).toBe(404);
    });

    test("it is 403 for a member", async () => {
      user = { id: "m", role: "member" };
      reg(sid, meta());
      expect((await post(`/ai-calls/${sid}/listen`, {})).status).toBe(403);
    });

    test("it is 404 for a call the owner can't see", async () => {
      reg(sid, meta({ line: hiddenLine }));
      expect((await post(`/ai-calls/${sid}/listen`, {})).status).toBe(404);
    });

    test("it is 409 for a call that is not live", async () => {
      const res = await post(`/ai-calls/${sid}/listen`, {});
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "The call isn't live." });
    });

    test("it returns a ticket for an owner on a live visible call", async () => {
      reg(sid, meta());
      const res = await post(`/ai-calls/${sid}/listen`, {});
      expect(res.status).toBe(200);
      const { ticket } = await res.json();
      expect(ticket).toMatch(/^[0-9a-f]{64}$/);
      expect(listenTickets.consume(ticket)).toEqual({
        userId: owner.id,
        workspaceId: ws,
        callSid: sid,
      });
      // The fork starts when the tab's socket connects, not here.
      expect(getProvider).not.toHaveBeenCalled();
    });
  });
});
