jest.mock("../../src/db", () => ({ query: jest.fn() }));
jest.mock("../../src/memory/outreachClient", () => ({
  fetchStages: jest.fn(),
}));
jest.mock("../../src/memory/outreachContext", () => ({
  saveStages: jest.fn(),
}));
jest.mock("../../src/outreachIntake/config", () => ({
  getConfig: jest.fn(),
}));
jest.mock("../../src/receptionist/config", () => ({
  getConfig: jest.fn(),
}));
const pool = require("../../src/db");
const client = require("../../src/memory/outreachClient");
const ctx = require("../../src/memory/outreachContext");
const intake = require("../../src/outreachIntake/config");
const receptionist = require("../../src/receptionist/config");
const job = require("../../src/memory/refreshJob");

const ws = "00000000-0000-4000-8000-000000000001";
const configured = {
  memoryEnabled: true,
  outreachContext: { url: "https://o", token: "t", secret: "s" },
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.useRealTimers();
  intake.getConfig.mockReturnValue({ workspaceId: ws });
  receptionist.getConfig.mockReturnValue(configured);
});

describe("nextRunAt", () => {
  test("is the next 03:00 New York, across DST", () => {
    // Winter (EST, UTC-5)
    expect(job.nextRunAt(new Date("2026-01-15T12:00:00Z")).toISOString()).toBe(
      "2026-01-16T08:00:00.000Z",
    );
    // Before 03:00 the same day
    expect(job.nextRunAt(new Date("2026-01-15T07:00:00Z")).toISOString()).toBe(
      "2026-01-15T08:00:00.000Z",
    );
    // Exactly 03:00 moves to the next day
    expect(job.nextRunAt(new Date("2026-01-15T08:00:00Z")).toISOString()).toBe(
      "2026-01-16T08:00:00.000Z",
    );
    // Summer (EDT, UTC-4)
    expect(job.nextRunAt(new Date("2026-07-15T12:00:00Z")).toISOString()).toBe(
      "2026-07-16T07:00:00.000Z",
    );
    // Spring forward 2026-03-08: the 7th's run is 08:00Z, the 8th's is 07:00Z
    expect(job.nextRunAt(new Date("2026-03-07T12:00:00Z")).toISOString()).toBe(
      "2026-03-08T07:00:00.000Z",
    );
    // Fall back 2026-11-01: the run after is at UTC-5
    expect(job.nextRunAt(new Date("2026-10-31T12:00:00Z")).toISOString()).toBe(
      "2026-11-01T08:00:00.000Z",
    );
  });
});

describe("refreshStages", () => {
  test("batches 1,200 phones as 500/500/200", async () => {
    const phones = Array.from(
      { length: 1200 },
      (_, i) => `+1555${1000000 + i}`,
    );
    pool.query.mockResolvedValue({ rows: phones.map((phone) => ({ phone })) });
    client.fetchStages.mockImplementation(async (batch) =>
      batch.map((phone) => ({ phone, found: false })),
    );
    const out = await job.refreshStages(ws);
    expect(client.fetchStages.mock.calls.map((c) => c[0].length)).toEqual([
      500, 500, 200,
    ]);
    // Outreach allows itself 15 s for 500 phones; the client waits longer.
    for (const [, options] of client.fetchStages.mock.calls)
      expect(options).toEqual({ timeoutMs: 20000 });
    expect(ctx.saveStages).toHaveBeenCalledTimes(3);
    expect(ctx.saveStages.mock.calls[0][0]).toBe(ws);
    expect(out).toEqual({ fetched: 1200, failedBatches: 0 });
  });

  test("a failing batch is logged without numbers and the next still runs", async () => {
    const phones = Array.from({ length: 600 }, (_, i) => `+1555${2000000 + i}`);
    pool.query.mockResolvedValue({ rows: phones.map((phone) => ({ phone })) });
    client.fetchStages
      .mockRejectedValueOnce(new Error("boom +15552000000"))
      .mockImplementationOnce(async (b) => b.map((phone) => ({ phone })));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const out = await job.refreshStages(ws);
    expect(client.fetchStages).toHaveBeenCalledTimes(2);
    expect(ctx.saveStages).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ fetched: 100, failedBatches: 1 });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/\+1555/);
    warn.mockRestore();
  });

  test("no contacts means no calls", async () => {
    pool.query.mockResolvedValue({ rows: [] });
    await job.refreshStages(ws);
    expect(client.fetchStages).not.toHaveBeenCalled();
  });
});

describe("startRefreshJob", () => {
  test("does not start when disabled", () => {
    jest.useFakeTimers();
    receptionist.getConfig.mockReturnValue({
      ...configured,
      memoryEnabled: false,
    });
    expect(job.startRefreshJob()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("does not start when outreach is not configured", () => {
    jest.useFakeTimers();
    receptionist.getConfig.mockReturnValue({
      memoryEnabled: true,
      outreachContext: { url: null, token: "t", secret: "s" },
    });
    expect(job.startRefreshJob()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("does not start without the Iron Wing workspace", () => {
    jest.useFakeTimers();
    intake.getConfig.mockReturnValue({ workspaceId: null });
    expect(job.startRefreshJob()).toBe(false);
  });

  test("runs at 03:00 New York and re-arms after success and failure", async () => {
    jest.useFakeTimers({ now: new Date("2026-01-15T12:00:00Z") });
    pool.query.mockResolvedValueOnce({ rows: [] });
    pool.query.mockRejectedValueOnce(new Error("db down"));
    pool.query.mockResolvedValue({ rows: [] });
    const err = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(job.startRefreshJob()).toBe(true);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(20 * 3600 * 1000 + 1000);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(24 * 3600 * 1000);
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(1);
    err.mockRestore();
    job.stopRefreshJob();
    expect(jest.getTimerCount()).toBe(0);
  });
});
