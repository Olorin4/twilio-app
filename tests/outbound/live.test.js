const live = require("../../src/outbound/live");

describe("outbound live registry", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    live.unregister("CA1");
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("register makes the controls available and emits", () => {
    const listener = jest.fn();
    live.events.on("CA1", listener);
    const controls = {
      ownerNote: jest.fn(),
      endByOwner: jest.fn(),
      machineVerdict: jest.fn(),
    };
    live.register("CA1", controls);
    expect(live.get("CA1")).toBe(controls);
    expect(listener).toHaveBeenCalledTimes(1);
    live.events.off("CA1", listener);
  });

  test("list returns registered calls of the workspace only, newest first", () => {
    const meta = (workspaceId, startedAt) => ({
      workspaceId,
      direction: "inbound",
      personaName: "Jack",
      line: "+15550000001",
      other: "+15551230009",
      startedAt,
    });
    live.register("CA1", {}, meta("W", "2026-11-30T10:00:00.000Z"));
    live.register("CA2", {}, meta("W", "2026-11-30T10:05:00.000Z"));
    live.register("CA3", {}, meta("X", "2026-11-30T10:10:00.000Z"));
    const calls = live.list("W");
    expect(calls.map((c) => c.callSid)).toEqual(["CA2", "CA1"]);
    expect(calls[0]).toMatchObject({
      direction: "inbound",
      line: "+15550000001",
      other: "+15551230009",
      personaName: "Jack",
    });
    live.unregister("CA2");
    live.unregister("CA3");
  });

  test("unregister removes a call from list", () => {
    live.register(
      "CA1",
      {},
      { workspaceId: "W", startedAt: "2026-11-30T10:00:00.000Z" },
    );
    expect(live.list("W")).toHaveLength(1);
    live.unregister("CA1");
    expect(live.list("W")).toEqual([]);
  });

  test("meta outlives unregister by 60 s, as the transcript does, but leaves the list", () => {
    const given = { workspaceId: "W", line: "+15550000001", startedAt: "t" };
    live.register("CA1", {}, given);
    expect(live.meta("CA1")).toBe(given);
    live.unregister("CA1");
    // The ended call's view still knows its line...
    expect(live.meta("CA1")).toBe(given);
    // ...but Live now shows only registered calls.
    expect(live.list("W")).toEqual([]);
    jest.advanceTimersByTime(59_999);
    expect(live.meta("CA1")).toBe(given);
    jest.advanceTimersByTime(1);
    expect(live.meta("CA1")).toBeUndefined();
  });

  test("registering again keeps the meta past an earlier unregister's expiry", () => {
    const given = { workspaceId: "W" };
    live.register("CA1", {}, given);
    live.unregister("CA1");
    jest.advanceTimersByTime(30_000);
    live.register("CA1", {}, given);
    jest.advanceTimersByTime(60_000);
    expect(live.meta("CA1")).toBe(given);
    expect(live.list("W")).toHaveLength(1);
  });

  test("register without meta stays out of list but get() works", () => {
    const controls = {};
    live.register("CA1", controls);
    expect(live.get("CA1")).toBe(controls);
    expect(live.list(undefined)).toEqual([]);
  });

  test("events also emit the callSid on a shared channel", () => {
    const listener = jest.fn();
    live.events.on("change", listener);
    live.register("CA1", {});
    live.publishTranscript("CA1", [{ role: "agent", text: "hi" }]);
    live.unregister("CA1");
    expect(listener.mock.calls.map((c) => c[0])).toEqual(["CA1", "CA1", "CA1"]);
    live.events.off("change", listener);
  });

  test("publishTranscript stores entries and emits", () => {
    const listener = jest.fn();
    live.events.on("change", listener);
    const entries = [{ role: "caller", text: "hello" }];
    live.publishTranscript("CA1", entries);
    expect(live.readTranscript("CA1")).toEqual(entries);
    expect(listener).toHaveBeenCalledWith("CA1");
    live.events.off("change", listener);
  });

  test("unregister drops controls, keeps transcript 60s, wasSeen for 10 minutes", () => {
    live.register("CA1", {});
    live.publishTranscript("CA1", [{ role: "agent", text: "hi" }]);
    live.unregister("CA1");
    expect(live.get("CA1")).toBeUndefined();
    expect(live.readTranscript("CA1")).toHaveLength(1);
    jest.advanceTimersByTime(59_000);
    expect(live.readTranscript("CA1")).toHaveLength(1);
    jest.advanceTimersByTime(1_001);
    expect(live.readTranscript("CA1")).toEqual([]);
    expect(live.wasSeen("CA1")).toBe(true);
    jest.advanceTimersByTime(10 * 60_000);
    expect(live.wasSeen("CA1")).toBe(false);
  });

  test("wasSeen is false for a call that never registered", () => {
    expect(live.wasSeen("CA-never")).toBe(false);
    // Unregistering a sid that never registered does not mark it seen.
    live.unregister("CA-never");
    expect(live.wasSeen("CA-never")).toBe(false);
  });

  test("a call longer than 10 minutes stays seen until 10 minutes after it ends", () => {
    live.register("CA1", {});
    // An hour-long call (RECEPTIONIST_MAX_CALL_SECONDS allows 3600).
    jest.advanceTimersByTime(60 * 60_000);
    expect(live.wasSeen("CA1")).toBe(true);
    live.unregister("CA1");
    jest.advanceTimersByTime(10 * 60_000 - 1);
    expect(live.wasSeen("CA1")).toBe(true);
    jest.advanceTimersByTime(1);
    expect(live.wasSeen("CA1")).toBe(false);
  });
});
