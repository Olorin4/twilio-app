const { shouldEnqueue } = require("../../src/outreachIntake/outbox");

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const env = { OUTREACH_INTAKE_WORKSPACE_ID: WORKSPACE };
const row = { call_sid: `CA${"1".repeat(32)}`, workspace_id: WORKSPACE };

test("an inbound lead of the configured workspace is queued", () => {
  expect(shouldEnqueue({ ...row, outcome: "lead" }, 1, env)).toBe(true);
});

test("outbound lead queues no Outreach event", () => {
  expect(
    shouldEnqueue({ ...row, outcome: "lead", direction: "outbound" }, 1, env),
  ).toBe(false);
  expect(
    shouldEnqueue(
      { ...row, outcome: "not_a_lead", direction: "outbound" },
      2,
      env,
    ),
  ).toBe(false);
});
