jest.mock("../../src/token", () => ({
  callerId: "+15550000001",
  getIdentity: () => "operator",
}));
jest.mock("../../src/db", () => ({ query: jest.fn() }));
jest.mock("../../src/receptionist/store", () => ({
  startCall: jest.fn(),
  finishCall: jest.fn(),
  findContact: jest.fn(),
  countContacts: jest.fn(),
  discardCall: jest.fn(),
}));
jest.mock("../../src/receptionist/routing", () => ({
  decideRoute: jest.fn(),
  resolveProfile: jest.fn(),
}));
jest.mock("../../src/providerContext", () => ({
  getProviderForWebhook: jest.fn(),
}));

const store = require("../../src/receptionist/store");
const {
  decideRoute,
  resolveProfile,
} = require("../../src/receptionist/routing");
const { getProviderForWebhook } = require("../../src/providerContext");
const { getConfig } = require("../../src/receptionist/config");
const tokens = require("../../src/receptionist/tokens");
const twimlModule = require("../../src/receptionist/twiml");
const { relayTwiml, agentTwiml, endedHandler } = twimlModule;
const { voiceResponse } = require("../../src/callResponse");
const { isTwilioWebhook } = require("../../src/security");

const sid = `CA${"1".repeat(32)}`;
const ws = "00000000-0000-4000-8000-000000000001";
const id = "00000000-0000-4000-8000-000000000002";
const body = { CallSid: sid, From: "+15551230009", To: "+15550000001" };
const verified = { ...body, StirVerstat: "TN-Validation-Passed-A" };
const { JACK } = require("../../src/receptionist/seed/jack");
const jackId = "00000000-0000-4000-8000-0000000000a1";
const jack = {
  ...JACK,
  id: jackId,
  workspaceId: ws,
  isDefault: true,
  enabled: true,
  voice: null,
};
const kelevo = "00000000-0000-4000-8000-000000000003";
const supportId = "00000000-0000-4000-8000-0000000000c3";
const support = {
  id: supportId,
  workspaceId: kelevo,
  kind: "support",
  name: "Support",
  personaName: "Sam",
  companyName: "KelevoTMS",
  greeting: "Thanks for calling KelevoTMS support. This is Sam.",
  voice: "kelevoVoice123",
  enabled: true,
  isDefault: false,
  dailyLimit: 20,
};

function response() {
  return {
    type: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
    sendStatus: jest.fn().mockReturnThis(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://example.test";
  process.env.RECEPTIONIST_ENABLED = "true";
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
  resolveProfile.mockResolvedValue(jack);
  store.countContacts.mockResolvedValue(1);
});
afterEach(() => {
  delete process.env.TWILIO_WEBHOOK_BASE_URL;
  delete process.env.RECEPTIONIST_ENABLED;
  delete process.env.MEMORY_ENABLED;
  delete process.env.RECEPTIONIST_SAY_VOICE;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("relayTwiml", () => {
  test("carries the token as a Parameter, never in the URL", () => {
    const xml = relayTwiml({
      token: "tok123",
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile: jack,
    });
    expect(xml).toContain('url="wss://example.test/receptionist/ws"');
    expect(xml).toContain('action="https://example.test/receptionist/ended"');
    expect(xml).toContain('<Parameter name="token" value="tok123"/>');
    expect(xml).toContain('voice="7EzWGsX10sAS4c9m9cPf"');
    expect(xml).toContain('ttsProvider="ElevenLabs"');
    expect(xml).toContain('welcomeGreetingInterruptible="none"');
    expect(xml).toContain('dtmfDetection="true"');
    // Partial transcripts tell the session the caller is still talking.
    expect(xml).toContain('partialPrompts="true"');
    expect(xml).not.toMatch(/wss:[^"]*tok123/);
  });

  test("the greeting names Jack and says nothing about AI or transcription", () => {
    // The owner's decision: Jack says he is an AI when a caller asks, not in
    // the welcome message. The relay speaks the profile's greeting; there is
    // no hard-coded copy left in twiml.js.
    const GREETING = JACK.greeting;
    expect(twimlModule.GREETING).toBeUndefined();
    expect(GREETING).toBe(
      "Thanks for calling Iron Wing Dispatching. This is Jack. How can I help you today?",
    );
    expect(GREETING).not.toMatch(/\bAI\b|assistant|transcribed|recorded/i);
    // The line takes every kind of business call, so the opener is general.
    expect(GREETING).toMatch(/How can I help you today\?$/);
    expect(GREETING).not.toContain("for your truck");
    const xml = relayTwiml({
      token: "t",
      config: getConfig({}),
      baseUrl: "https://example.test/",
      profile: jack,
    });
    expect(xml).toContain("This is Jack. How can I help you today?");
  });

  test("the relay uses the profile's greeting and voice", () => {
    const xml = relayTwiml({
      token: "t",
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile: support,
    });
    expect(xml).toContain(`welcomeGreeting="${support.greeting}"`);
    expect(xml).toContain('voice="kelevoVoice123"');
    expect(xml).not.toContain("Iron Wing");
    // A profile without a voice uses the configured one.
    const fallback = relayTwiml({
      token: "t",
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile: { ...support, voice: null },
    });
    expect(fallback).toContain(`voice="${getConfig({}).voice}"`);
  });

  test("connection calls use the connection-scoped paths", () => {
    const xml = relayTwiml({
      token: "t",
      connectionId: id,
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile: jack,
    });
    expect(xml).toContain(
      `url="wss://example.test/webhooks/${id}/receptionist/ws"`,
    );
    expect(xml).toContain(
      `action="https://example.test/webhooks/${id}/receptionist/ended"`,
    );
  });

  test("twiml inbound output unchanged", () => {
    // Byte for byte what inbound calls received before outbound calls existed.
    const xml = relayTwiml({
      token: "tok",
      connectionId: id,
      config: getConfig({}),
      baseUrl: "https://example.test",
      profile: jack,
    });
    expect(xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response>' +
        `<Connect action="https://example.test/webhooks/${id}/receptionist/ended">` +
        `<ConversationRelay url="wss://example.test/webhooks/${id}/receptionist/ws"` +
        ` welcomeGreeting="${JACK.greeting}" welcomeGreetingInterruptible="none"` +
        ' ttsProvider="ElevenLabs" voice="7EzWGsX10sAS4c9m9cPf" language="en-US"' +
        ' dtmfDetection="true" interruptible="any" partialPrompts="true">' +
        '<Parameter name="token" value="tok"/></ConversationRelay></Connect></Response>',
    );
  });

  test("without a greeting the relay says nothing first", () => {
    const relay = (greeting) =>
      relayTwiml({
        token: "tok",
        connectionId: id,
        config: getConfig({}),
        baseUrl: "https://example.test",
        profile: jack,
        greeting,
      });
    for (const greeting of [null, ""]) {
      const xml = relay(greeting);
      expect(xml).not.toContain("welcomeGreeting");
      expect(xml).toContain('interruptible="any"');
      expect(xml).toContain('<Parameter name="token" value="tok"/>');
    }
    // Left undefined, it is the profile's greeting, as before.
    expect(relay(undefined)).toContain(`welcomeGreeting="${JACK.greeting}"`);
  });
});

describe("tokens", () => {
  test("a token returns its context once", () => {
    const context = { callSid: sid, workspaceId: ws, from: "+15551230009" };
    const t = tokens.mint(context);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokens.consume(t, sid)).toEqual(context);
    expect(tokens.consume(t, sid)).toBeNull();
  });

  test("tokens are single use and bound to the call", () => {
    const t = tokens.mint({ callSid: sid, workspaceId: ws, from: "x" });
    expect(tokens.consume(t, `CA${"2".repeat(32)}`)).toBeNull();
    expect(tokens.consume(t, sid)).toBeNull(); // burned by the failed attempt
  });

  test("tokens expire after 60 seconds", () => {
    jest.useFakeTimers();
    const t = tokens.mint({ callSid: sid, workspaceId: ws, from: "x" });
    jest.advanceTimersByTime(61_000);
    expect(tokens.consume(t, sid)).toBeNull();
  });

  test("an unknown or malformed token is refused", () => {
    expect(tokens.consume("nope", sid)).toBeNull();
    expect(tokens.consume(undefined, sid)).toBeNull();
  });
});

describe("agentTwiml", () => {
  test("an agent call records its start and returns ConversationRelay with a live token", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    const xml = await agentTwiml({ body });
    expect(xml).toContain("<ConversationRelay");
    expect(resolveProfile).toHaveBeenCalledWith(undefined);
    expect(decideRoute).toHaveBeenCalledWith(
      expect.objectContaining({ profile: jack }),
    );
    expect(store.startCall).toHaveBeenCalledWith({
      callSid: sid,
      workspaceId: ws,
      connectionId: null,
      from: "+15551230009",
      agentProfileId: jackId,
      callerVerified: false,
    });
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual({
      callSid: sid,
      workspaceId: ws,
      connectionId: null,
      from: "+15551230009",
      agentProfileId: jackId,
      lineNumber: "+15550000001",
    });
    expect(xml).toContain(`welcomeGreeting="${JACK.greeting}"`);
  });

  test("the token context carries the profile and its workspace", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    resolveProfile.mockResolvedValue(support);
    const provider = {
      id,
      workspaceId: kelevo,
      phoneNumber: body.To,
      handler: "ai_agent",
      agentProfileId: supportId,
    };
    const xml = await agentTwiml({
      body,
      provider,
      connection: { id, workspaceId: kelevo },
    });
    expect(resolveProfile).toHaveBeenCalledWith(provider);
    const context = {
      callSid: sid,
      workspaceId: kelevo,
      connectionId: id,
      from: "+15551230009",
      agentProfileId: supportId,
    };
    expect(store.startCall).toHaveBeenCalledWith({
      ...context,
      callerVerified: false,
    });
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual({
      ...context,
      lineNumber: body.To,
    });
    expect(context.workspaceId).not.toBe(ws);
    expect(xml).toContain(`welcomeGreeting="${support.greeting}"`);
  });

  test("an inbound call from a saved contact gets their notes in the call context", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    resolveProfile.mockResolvedValueOnce(support);
    store.findContact.mockResolvedValueOnce({
      name: "Francisco",
      notes: "Runs two reefers out of Laredo.",
    });
    const xml = await agentTwiml({
      // STIR/SHAKEN full attestation: the caller owns this number.
      body: verified,
      provider: { id, workspaceId: kelevo, phoneNumber: body.To },
      connection: { id, workspaceId: kelevo },
    });
    expect(store.findContact).toHaveBeenCalledWith(kelevo, body.From);
    // The call row is opened exactly as before.
    expect(store.startCall).toHaveBeenCalledWith({
      callSid: sid,
      workspaceId: kelevo,
      connectionId: id,
      from: body.From,
      agentProfileId: supportId,
      callerVerified: true,
    });
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    const context = tokens.consume(token, sid);
    expect(context.callerNotes).toBe("Runs two reefers out of Laredo.");

    // The session puts them in the first user message.
    const { createSession } = require("../../src/receptionist/session");
    const agent = {
      prewarm: jest.fn().mockResolvedValue(),
      runTurn: jest.fn(async (history) => ({
        history,
        spoken: "",
        end: null,
        carrier: null,
        failed: false,
      })),
    };
    const session = createSession({
      send: () => {},
      close: () => {},
      agent,
      config: getConfig({}),
      context,
      profile: support,
      onFinished: () => {},
    });
    session.handle({ type: "setup", callSid: sid });
    await session.handle({ type: "prompt", voicePrompt: "hi", last: true });
    const first = agent.runTurn.mock.calls[0][0][0].content;
    expect(first).toMatch(/^<call_context>/);
    expect(first).toContain(
      "<caller_notes>\nRuns two reefers out of Laredo.\n</caller_notes>",
    );
    session.closed();
  });

  test("notes are read only for a caller ID verified with attestation A", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    // A spoofed caller ID must not get a saved contact's notes.
    for (const StirVerstat of [
      "TN-Validation-Passed-B",
      "TN-Validation-Passed-C",
      "TN-Validation-Failed-A",
      "No-TN-Validation",
      undefined,
    ]) {
      const xml = await agentTwiml({ body: { ...body, StirVerstat } });
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
    }
    expect(store.findContact).not.toHaveBeenCalled();
    store.findContact.mockResolvedValueOnce({ name: "F", notes: "Known." });
    const xml = await agentTwiml({ body: verified });
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid).callerNotes).toBe("Known.");
  });

  test("a missing or failing notes lookup still gets the agent, without notes", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    for (const arrange of [
      () => store.findContact.mockResolvedValueOnce(null),
      () => store.findContact.mockResolvedValueOnce({ name: "X", notes: null }),
      () => store.findContact.mockRejectedValueOnce(new Error("db down")),
    ]) {
      arrange();
      const xml = await agentTwiml({ body: verified });
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
    }
    expect(store.findContact).toHaveBeenCalledTimes(3);
    // A blocked caller ID is not looked up.
    store.findContact.mockClear();
    expect(
      await agentTwiml({ body: { ...verified, From: undefined } }),
    ).toContain("<ConversationRelay");
    expect(store.findContact).not.toHaveBeenCalled();
  });

  test("a hung notes lookup gives up after 300 ms and the agent still answers", async () => {
    jest.useFakeTimers();
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    store.findContact.mockReturnValueOnce(new Promise(() => {}));
    let xml;
    agentTwiml({ body: verified }).then((value) => (xml = value));
    await jest.advanceTimersByTimeAsync(299);
    expect(xml).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(xml).toContain("<ConversationRelay");
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
    expect(store.discardCall).not.toHaveBeenCalled();
  });

  test("a number shared by several saved contacts carries no notes", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    for (const count of [0, 2, 3]) {
      store.findContact.mockResolvedValueOnce({ name: "F", notes: "Known." });
      store.countContacts.mockResolvedValueOnce(count);
      const xml = await agentTwiml({ body: verified });
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
    }
    expect(store.countContacts).toHaveBeenCalledWith(ws, body.From);
    // A failing count is no notes, never an error.
    store.findContact.mockResolvedValueOnce({ name: "F", notes: "Known." });
    store.countContacts.mockRejectedValueOnce(new Error("db down"));
    const xml = await agentTwiml({ body: verified });
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
  });

  test("a hung contact count gives up within the notes' 300 ms", async () => {
    jest.useFakeTimers();
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    store.findContact.mockResolvedValueOnce({ name: "F", notes: "Known." });
    store.countContacts.mockReturnValueOnce(new Promise(() => {}));
    let xml;
    agentTwiml({ body: verified }).then((value) => (xml = value));
    await jest.advanceTimersByTimeAsync(300);
    expect(xml).toContain("<ConversationRelay");
    const token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid).callerNotes).toBeUndefined();
  });

  describe("the contact type for open dispatch", () => {
    const typeOf = async (callBody = verified) => {
      const xml = await agentTwiml({ body: callBody });
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      return tokens.consume(token, sid).contactType;
    };
    beforeEach(() => {
      decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    });

    test("a verified caller's single contact type is carried", async () => {
      store.findContact.mockResolvedValueOnce({
        name: "D",
        notes: null,
        contact_type: "driver",
      });
      expect(await typeOf()).toBe("driver");
    });

    test("a contact without a type carries none", async () => {
      store.findContact.mockResolvedValueOnce({
        name: "D",
        notes: "n",
        contact_type: null,
      });
      expect(await typeOf()).toBeUndefined();
    });

    test("a number shared by two contacts carries no type and no notes", async () => {
      store.findContact.mockResolvedValueOnce({
        name: "D",
        notes: "Known.",
        contact_type: "driver",
      });
      store.countContacts.mockResolvedValueOnce(2);
      const xml = await agentTwiml({ body: verified });
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      const context = tokens.consume(token, sid);
      expect(context.contactType).toBeUndefined();
      expect(context.callerNotes).toBeUndefined();
    });

    test("an unverified or missing attestation carries no type", async () => {
      const driver = { name: "D", notes: null, contact_type: "driver" };
      try {
        store.findContact.mockResolvedValueOnce(driver);
        expect(
          await typeOf({ ...body, StirVerstat: "TN-Validation-Passed-B" }),
        ).toBeUndefined();
        store.findContact.mockResolvedValueOnce(driver);
        expect(await typeOf(body)).toBeUndefined();
      } finally {
        // A failure above must not leave a queued answer for the next test.
        store.findContact.mockReset();
      }
    });

    test("the type does not depend on memory being on", async () => {
      process.env.MEMORY_ENABLED = "false";
      store.findContact.mockResolvedValueOnce({
        name: "D",
        notes: null,
        contact_type: "driver",
      });
      expect(await typeOf()).toBe("driver");
    });

    test("a contact read that never resolves carries no type and the call still connects", async () => {
      jest.useFakeTimers();
      store.findContact.mockReturnValueOnce(new Promise(() => {}));
      let xml;
      agentTwiml({ body: verified }).then((value) => (xml = value));
      await jest.advanceTimersByTimeAsync(300);
      expect(xml).toContain("<ConversationRelay");
      const token = /name="token" value="([^"]+)"/.exec(xml)[1];
      expect(tokens.consume(token, sid).contactType).toBeUndefined();
    });
  });

  test("with memory on the token carries the caller ID's attestation", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    process.env.MEMORY_ENABLED = "true";
    store.findContact.mockResolvedValueOnce(null);
    let xml = await agentTwiml({ body: verified });
    let token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).toEqual({
      callSid: sid,
      workspaceId: ws,
      connectionId: null,
      from: body.From,
      agentProfileId: jackId,
      lineNumber: body.To,
      stirVerstat: "TN-Validation-Passed-A",
    });
    // The call row is opened exactly as before.
    expect(store.startCall).toHaveBeenLastCalledWith({
      callSid: sid,
      workspaceId: ws,
      connectionId: null,
      from: body.From,
      agentProfileId: jackId,
      callerVerified: true,
    });
    // No attestation, nothing carried.
    xml = await agentTwiml({ body });
    token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).not.toHaveProperty("stirVerstat");
    // With memory off the token is 3a's.
    delete process.env.MEMORY_ENABLED;
    store.findContact.mockResolvedValueOnce(null);
    xml = await agentTwiml({ body: verified });
    token = /name="token" value="([^"]+)"/.exec(xml)[1];
    expect(tokens.consume(token, sid)).not.toHaveProperty("stirVerstat");
  });

  test("a call with no profile is routed with none and gets null", async () => {
    resolveProfile.mockResolvedValue(null);
    decideRoute.mockResolvedValue({ agent: false, reason: "no_agent" });
    expect(await agentTwiml({ body })).toBeNull();
    expect(decideRoute).toHaveBeenCalledWith(
      expect.objectContaining({ profile: null }),
    );
    expect(store.startCall).not.toHaveBeenCalled();
  });

  test("a failed profile lookup falls back", async () => {
    resolveProfile.mockRejectedValue(new Error("database down"));
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    expect(await agentTwiml({ body })).toBeNull();
    expect(store.startCall).not.toHaveBeenCalled();
  });

  test("a connection call is scoped to its connection", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    const provider = { id, workspaceId: ws, phoneNumber: body.To };
    const xml = await agentTwiml({
      body,
      provider,
      connection: { id, workspaceId: ws },
    });
    expect(decideRoute).toHaveBeenCalledWith(
      expect.objectContaining({ from: body.From, to: body.To, provider }),
    );
    expect(xml).toContain(`/webhooks/${id}/receptionist/ws`);
    expect(store.startCall).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: id }),
    );
  });

  test("a blocked caller ID is recorded as anonymous", async () => {
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    await agentTwiml({ body: { ...body, From: undefined } });
    expect(store.startCall).toHaveBeenCalledWith(
      expect.objectContaining({ from: "anonymous" }),
    );
  });

  test("a call the agent should not take returns null", async () => {
    decideRoute.mockResolvedValue({ agent: false, reason: "contact" });
    expect(await agentTwiml({ body })).toBeNull();
    expect(store.startCall).not.toHaveBeenCalled();
  });

  test("with the feature off nothing is looked up", async () => {
    delete process.env.RECEPTIONIST_ENABLED;
    expect(await agentTwiml({ body })).toBeNull();
    expect(decideRoute).not.toHaveBeenCalled();
    expect(resolveProfile).not.toHaveBeenCalled();
  });

  test("any failure returns null so the call follows today's path", async () => {
    decideRoute.mockRejectedValue(new Error("database down"));
    expect(await agentTwiml({ body })).toBeNull();
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    store.startCall.mockRejectedValueOnce(new Error("table missing"));
    expect(await agentTwiml({ body })).toBeNull();
  });

  test("without a public base URL the agent cannot be reached, so null", async () => {
    delete process.env.TWILIO_WEBHOOK_BASE_URL;
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    expect(await agentTwiml({ body })).toBeNull();
  });
});

describe("endedHandler", () => {
  test("a failed session falls back to today's TwiML and leaves the row to finalize", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-11-16T15:00:00Z"));
    const res = response();
    await endedHandler({ body: { ...body, SessionStatus: "failed" } }, res);
    expect(res.send.mock.calls[0][0]).toBe(voiceResponse(body));
    expect(res.send.mock.calls[0][0]).toMatch(
      /<Dial[^>]*>.*operator<\/Client>/,
    );
    expect(store.finishCall).not.toHaveBeenCalled();
  });

  test("a failed connection session falls back with that connection's provider", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-11-16T15:00:00Z"));
    const provider = { id, workspaceId: ws, phoneNumber: body.To };
    getProviderForWebhook.mockResolvedValue(provider);
    const res = response();
    const connection = { id, workspaceId: ws };
    await endedHandler(
      {
        body: { ...body, SessionStatus: "failed" },
        providerConnection: connection,
      },
      res,
    );
    expect(getProviderForWebhook).toHaveBeenCalledWith(connection, body.To);
    expect(res.send.mock.calls[0][0]).toBe(voiceResponse(body, provider));
  });

  test("if the fallback itself fails the caller still hears something", async () => {
    getProviderForWebhook.mockRejectedValue(new Error("no number"));
    const res = response();
    await endedHandler(
      {
        body: { ...body, SessionStatus: "failed" },
        providerConnection: { id, workspaceId: ws },
      },
      res,
    );
    expect(res.send.mock.calls[0][0]).toContain("<Say");
    expect(res.send.mock.calls[0][0]).toContain("call you back");
  });

  test("the ended fallback names no other business", async () => {
    const other = "00000000-0000-4000-8000-0000000000ff";
    getProviderForWebhook.mockRejectedValue(new Error("no number"));
    const failed = { ...body, SessionStatus: "failed" };
    let res = response();
    await endedHandler(
      { body: failed, providerConnection: { id, workspaceId: other } },
      res,
    );
    let twiml = res.send.mock.calls[0][0];
    expect(twiml).toContain(
      "Thank you for calling. Someone will call you back soon.",
    );
    expect(twiml).not.toMatch(/Iron Wing/);

    // The provider was found but the softphone TwiML itself failed.
    getProviderForWebhook.mockResolvedValue({
      id,
      workspaceId: other,
      phoneNumber: body.To,
    });
    const callResponse = require("../../src/callResponse");
    const spy = jest
      .spyOn(callResponse, "voiceResponse")
      .mockImplementation(() => {
        throw new Error("bad provider");
      });
    res = response();
    await endedHandler(
      { body: failed, providerConnection: { id, workspaceId: other } },
      res,
    );
    twiml = res.send.mock.calls[0][0];
    expect(twiml).toContain(
      "Thank you for calling. Someone will call you back soon.",
    );
    expect(twiml).not.toMatch(/Iron Wing/);

    // Iron Wing keeps today's line, on its connection and on the legacy path.
    getProviderForWebhook.mockResolvedValue({
      id,
      workspaceId: ws,
      phoneNumber: body.To,
    });
    for (const req of [
      { body: failed, providerConnection: { id, workspaceId: ws } },
      { body: failed },
    ]) {
      res = response();
      await endedHandler(req, res);
      expect(res.send.mock.calls[0][0]).toContain(
        "Thank you for calling Iron Wing Dispatching. One of our representatives will call you back soon.",
      );
    }
    spy.mockRestore();
  });

  test("a failed session rings the line's people", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-11-16T15:00:00Z"));
    const pool = require("../../src/db");
    const person = "00000000-0000-4000-8000-0000000000e1";
    const provider = {
      id,
      numberId: "00000000-0000-4000-8000-0000000000e2",
      workspaceId: ws,
      phoneNumber: body.To,
    };
    getProviderForWebhook.mockResolvedValue(provider);
    pool.query.mockResolvedValueOnce({ rows: [{ id: person }] });
    let res = response();
    await endedHandler(
      {
        body: { ...body, SessionStatus: "failed" },
        providerConnection: { id, workspaceId: ws },
      },
      res,
    );
    expect(res.send.mock.calls[0][0]).toContain(
      `<Identity>u${person.replace(/-/g, "")}_c${id.replace(/-/g, "")}</Identity>`,
    );
    // The legacy route rings the owners on the legacy number.
    pool.query.mockResolvedValueOnce({ rows: [{ id: person }] });
    res = response();
    await endedHandler({ body: { ...body, SessionStatus: "failed" } }, res);
    expect(res.send.mock.calls[0][0]).toContain(
      `>u${person.replace(/-/g, "")}_legacy</Client>`,
    );
  });

  test.each(["ended", "completed"])("a session that %s hangs up", async (s) => {
    const res = response();
    await endedHandler({ body: { CallSid: sid, SessionStatus: s } }, res);
    expect(res.type).toHaveBeenCalledWith("text/xml");
    expect(res.send.mock.calls[0][0]).toContain("<Hangup/>");
  });
});

describe("announcement voice", () => {
  const closedCallBody = { To: "+15550000001" };
  test("the announcements use the configured voice only when one is set", () => {
    delete process.env.TWILIO_WEBHOOK_BASE_URL;
    jest.useFakeTimers().setSystemTime(new Date("2026-11-16T05:00:00Z"));
    expect(voiceResponse(closedCallBody)).toContain("<Say>Hello!");
    process.env.RECEPTIONIST_SAY_VOICE = "Polly.Joanna-Neural";
    expect(voiceResponse(closedCallBody)).toContain(
      '<Say voice="Polly.Joanna-Neural">Hello!',
    );
  });
});

describe("login bypass", () => {
  const post = (path) => ({ method: "POST", path });
  test.each([
    "/voice",
    "/sms",
    "/sms-status",
    "/call-status",
    "/announcement/missed",
    "/announcement/closed/complete",
    `/webhooks/${id}/voice`,
    `/webhooks/${id}/announcement/missed/complete`,
    "/receptionist/ended",
    `/webhooks/${id}/receptionist/ended`,
  ])("%s is a Twilio webhook", (path) => {
    expect(isTwilioWebhook(post(path))).toBe(true);
  });
  test.each([
    ["GET", "/voice"],
    ["POST", "/leads"],
    ["POST", "/receptionist/ws"],
    ["POST", "/receptionist/ended/extra"],
    ["POST", "/webhooks/not-a-uuid/receptionist/ended"],
    ["POST", "/messages"],
  ])("%s %s still needs a login", (method, path) => {
    expect(isTwilioWebhook({ method, path })).toBe(false);
  });
});

describe("agentTwiml under a slow database", () => {
  test("a routing decision that hangs gives the call today's path within two seconds", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    decideRoute.mockReturnValue(new Promise(() => {}));
    const pending = agentTwiml({ body });
    await jest.advanceTimersByTimeAsync(1999);
    let settled = false;
    pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(2);
    expect(await pending).toBeNull();
    expect(store.startCall).not.toHaveBeenCalled();
  });

  test("a profile lookup slower than the deadline falls back within it", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    resolveProfile.mockReturnValue(new Promise(() => {}));
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    const pending = agentTwiml({ body });
    await jest.advanceTimersByTimeAsync(2001);
    expect(await pending).toBeNull();
    expect(decideRoute).not.toHaveBeenCalled();
    expect(store.startCall).not.toHaveBeenCalled();
  });

  test("a call record that lands after the deadline is discarded, not left as a phantom", async () => {
    jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick"] });
    decideRoute.mockResolvedValue({ agent: true, reason: "ok" });
    let finishInsert;
    store.startCall.mockReturnValue(
      new Promise((resolve) => (finishInsert = resolve)),
    );
    store.discardCall = jest.fn().mockResolvedValue();
    const pending = agentTwiml({ body });
    await jest.advanceTimersByTimeAsync(2001);
    expect(await pending).toBeNull();
    finishInsert();
    await jest.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.discardCall).toHaveBeenCalledWith(sid);
  });
});
