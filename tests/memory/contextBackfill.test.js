/* scripts/outreach-context-backfill.js: one fresh fetch per saved contact,
with a time limit longer than outreach's own route limit. */
jest.mock("../../src/db", () => ({ query: jest.fn(), end: jest.fn() }));
jest.mock("../../src/memory/outreachContext", () => ({
  getOutreachContext: jest.fn(),
}));
const { getOutreachContext } = require("../../src/memory/outreachContext");
const { backfill } = require("../../scripts/outreach-context-backfill");

const ws = "00000000-0000-4000-8000-000000000001";

test("fetches each contact fresh with a 12 s limit and counts the answers", async () => {
  const db = {
    query: jest.fn().mockResolvedValue({
      rows: [{ phone: "+15551230001" }, { phone: "+15551230002" }],
    }),
  };
  getOutreachContext
    .mockResolvedValueOnce({ context: { found: true }, stale: false })
    .mockResolvedValueOnce({ context: null, stale: true });
  const counts = await backfill({ workspaceId: ws, db, delayMs: 0 });
  expect(getOutreachContext.mock.calls).toEqual([
    [ws, "+15551230001", { fresh: true, timeoutMs: 12000 }],
    [ws, "+15551230002", { fresh: true, timeoutMs: 12000 }],
  ]);
  expect(counts).toEqual({ fetched: 1, found: 1, ambiguous: 0, failed: 1 });
});
