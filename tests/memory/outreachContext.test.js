jest.mock("../../src/db", () => ({ query: jest.fn() }));
jest.mock("../../src/memory/outreachClient", () => ({
  fetchContext: jest.fn(),
  fetchStages: jest.fn(),
}));
jest.mock("../../src/outreachIntake/config", () => ({
  getConfig: jest.fn(),
}));
const pool = require("../../src/db");
const client = require("../../src/memory/outreachClient");
const intake = require("../../src/outreachIntake/config");
const mem = require("../../src/memory/outreachContext");

const ws = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const phone = "+15551230009";

beforeEach(() => {
  jest.resetAllMocks();
  intake.getConfig.mockReturnValue({ workspaceId: ws });
});

test("fresh fetch saves full copy", async () => {
  const body = {
    found: true,
    party: { name: "Ann" },
    opportunity: { stage: "CONTACTED" },
    emails: [{ id: 1 }],
    activities: [],
    onboarding: null,
  };
  client.fetchContext.mockResolvedValue(body);
  pool.query.mockResolvedValue({ rows: [], rowCount: 1 });
  const out = await mem.getOutreachContext(ws, phone, { fresh: true });
  expect(client.fetchContext).toHaveBeenCalledWith(phone, {
    stageOnly: false,
    timeoutMs: 6000,
  });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/INSERT INTO outreach_context/);
  expect(sql).toMatch(/full_fetched_at/);
  expect(params[0]).toBe(ws);
  expect(params[1]).toBe(phone);
  expect(params[2]).toBe(true);
  expect(params[3]).toBe(false);
  expect(JSON.parse(params[4]).emails).toEqual([{ id: 1 }]);
  expect(out.context.found).toBe(true);
  expect(out.stale).toBe(false);
});

test("ambiguous answer is stored without person data", async () => {
  client.fetchContext.mockResolvedValue({
    found: false,
    ambiguous: true,
    party: { name: "x" },
  });
  pool.query.mockResolvedValue({ rows: [], rowCount: 1 });
  await mem.getOutreachContext(ws, phone, { fresh: true });
  const params = pool.query.mock.calls[0][1];
  expect(params[2]).toBe(false);
  expect(params[3]).toBe(true);
  expect(params[4]).toBeNull();
});

test("fresh failure returns kept copy marked stale", async () => {
  client.fetchContext.mockRejectedValue(new Error("outreach timeout"));
  const at = new Date("2026-11-01T00:00:00Z");
  pool.query.mockResolvedValue({
    rows: [
      {
        found: true,
        ambiguous: false,
        payload: { party: { name: "Ann" } },
        full_fetched_at: at,
        stage_fetched_at: null,
      },
    ],
  });
  const out = await mem.getOutreachContext(ws, phone, { fresh: true });
  expect(out.stale).toBe(true);
  expect(out.context.party.name).toBe("Ann");
  expect(out.fetchedAt).toBe(at);
});

test("fresh failure with no kept copy returns null context", async () => {
  client.fetchContext.mockRejectedValue(new Error("outreach unreachable"));
  pool.query.mockResolvedValue({ rows: [] });
  const out = await mem.getOutreachContext(ws, phone, { fresh: true });
  expect(out).toEqual({ context: null, stale: true, fetchedAt: null });
});

test("not fresh returns the kept copy only", async () => {
  pool.query.mockResolvedValue({ rows: [] });
  const out = await mem.getOutreachContext(ws, phone);
  expect(client.fetchContext).not.toHaveBeenCalled();
  expect(out.context).toBeNull();
});

test("stage refresh keeps emails", async () => {
  pool.query.mockResolvedValue({ rows: [], rowCount: 1 });
  await mem.saveStages(ws, [
    {
      phone,
      found: true,
      party: { name: "Ann" },
      opportunity: { stage: "WON" },
    },
  ]);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/outreach_context\.payload/);
  expect(sql).toMatch(/stage_fetched_at/);
  expect(sql).not.toMatch(/full_fetched_at\s*=/);
  const stage = JSON.parse(params[4]);
  expect(Object.keys(stage).sort()).toEqual(["opportunity", "party"]);
});

test("isOpenProspect: CONTACTED true, WON false, LOST false, none false, ambiguous false", async () => {
  const row = (found, stage, ambiguous = false) => ({
    rows: [
      {
        found,
        ambiguous,
        payload: stage ? { opportunity: { stage } } : null,
      },
    ],
  });
  pool.query.mockResolvedValueOnce(row(true, "CONTACTED"));
  expect(await mem.isOpenProspect(ws, phone)).toBe(true);
  pool.query.mockResolvedValueOnce(row(true, "WON"));
  expect(await mem.isOpenProspect(ws, phone)).toBe(false);
  pool.query.mockResolvedValueOnce(row(true, "LOST"));
  expect(await mem.isOpenProspect(ws, phone)).toBe(false);
  pool.query.mockResolvedValueOnce({ rows: [] });
  expect(await mem.isOpenProspect(ws, phone)).toBe(false);
  pool.query.mockResolvedValueOnce(row(false, null, true));
  expect(await mem.isOpenProspect(ws, phone)).toBe(false);
});

test("non-Iron-Wing workspace never calls outreach", async () => {
  const out = await mem.getOutreachContext(other, phone, { fresh: true });
  expect(out.context).toBeNull();
  mem.refreshInBackground(other, phone);
  await mem.saveStages(other, [{ phone, found: true }]);
  expect(await mem.isOpenProspect(other, phone)).toBe(false);
  expect(client.fetchContext).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
});

test("unset workspace config returns null context", async () => {
  intake.getConfig.mockReturnValue({ workspaceId: null });
  const out = await mem.getOutreachContext(ws, phone, { fresh: true });
  expect(out.context).toBeNull();
  expect(client.fetchContext).not.toHaveBeenCalled();
});

test("refreshInBackground swallows errors and logs no phone", async () => {
  const spy = jest.spyOn(console, "warn").mockImplementation(() => {});
  client.fetchContext.mockRejectedValue(new Error(`boom ${phone}`));
  expect(() => mem.refreshInBackground(ws, phone)).not.toThrow();
  await new Promise((r) => setImmediate(r));
  expect(client.fetchContext).toHaveBeenCalledWith(phone, {
    stageOnly: false,
    timeoutMs: 10000,
  });
  expect(JSON.stringify(spy.mock.calls)).not.toContain(phone);
  spy.mockRestore();
});

test("isKnownNumber: a saved contact or a kept copy, Iron Wing only", async () => {
  pool.query.mockResolvedValueOnce({ rows: [{ known: true }] });
  expect(await mem.isKnownNumber(ws, phone)).toBe(true);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/FROM phone_contacts/);
  expect(sql).toMatch(/FROM outreach_context/);
  expect(params).toEqual([ws, phone]);
  pool.query.mockResolvedValueOnce({ rows: [{ known: false }] });
  expect(await mem.isKnownNumber(ws, phone)).toBe(false);
  pool.query.mockClear();
  expect(await mem.isKnownNumber(other, phone)).toBe(false);
  expect(pool.query).not.toHaveBeenCalled();
});

test("the kept copy is as of its latest fetch, full or stage-only", async () => {
  const full = new Date("2026-11-01T00:00:00Z");
  const stage = new Date("2026-11-29T08:00:00Z");
  const kept = (full_fetched_at, stage_fetched_at) => ({
    rows: [
      {
        found: true,
        ambiguous: false,
        payload: { party: { name: "Ann" } },
        full_fetched_at,
        stage_fetched_at,
      },
    ],
  });
  pool.query.mockResolvedValueOnce(kept(full, stage));
  expect((await mem.getOutreachContext(ws, phone)).fetchedAt).toEqual(stage);
  pool.query.mockResolvedValueOnce(kept(stage, full));
  expect((await mem.getOutreachContext(ws, phone)).fetchedAt).toEqual(stage);
  pool.query.mockResolvedValueOnce(kept(null, stage));
  expect((await mem.getOutreachContext(ws, phone)).fetchedAt).toEqual(stage);
  pool.query.mockResolvedValueOnce(kept(full, null));
  expect((await mem.getOutreachContext(ws, phone)).fetchedAt).toEqual(full);
  // The same on the stale fallback.
  client.fetchContext.mockRejectedValue(new Error("outreach timeout"));
  pool.query.mockResolvedValueOnce(kept(full, stage));
  const stale = await mem.getOutreachContext(ws, phone, { fresh: true });
  expect(stale.stale).toBe(true);
  expect(stale.fetchedAt).toEqual(stage);
});
