jest.mock("../../src/db", () => ({ query: jest.fn(), connect: jest.fn() }));
const pool = require("../../src/db");
const store = require("../../src/receptionist/store");

const sid = `CA${"1".repeat(32)}`;
const ws = "00000000-0000-4000-8000-000000000001";
const profileId = "00000000-0000-4000-8000-0000000000a1";

// finishCall and updateSummary run in a transaction on a pooled client; the
// fake client sends its statements through pool.query so they can be seen.
beforeEach(() => {
  jest.clearAllMocks();
  pool.connect.mockResolvedValue({
    query: (...args) => pool.query(...args),
    release: jest.fn(),
  });
});
const callUpdate = () =>
  pool.query.mock.calls.find(([sql]) => /UPDATE receptionist_calls/.test(sql));

test("startCall records the call once", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.startCall({
    callSid: sid,
    workspaceId: ws,
    connectionId: null,
    from: "+15551230009",
    agentProfileId: profileId,
  });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/ON CONFLICT \(call_sid\) DO NOTHING/);
  expect(sql).toMatch(/agent_profile_id/);
  expect(params).toEqual([sid, ws, null, "+15551230009", profileId, null]);
});

test("startCall records whether the caller ID was verified", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.startCall({
    callSid: sid,
    workspaceId: ws,
    from: "+15551230009",
    agentProfileId: profileId,
    callerVerified: true,
  });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/caller_verified/);
  expect(params).toEqual([sid, ws, null, "+15551230009", profileId, true]);
});

test("startCall without a profile stores a null profile", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.startCall({ callSid: sid, workspaceId: ws, from: "x" });
  expect(pool.query.mock.calls[0][1]).toEqual([sid, ws, null, "x", null, null]);
});

test("finishCall only closes an open call and serialises json fields", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }], rowCount: 1 });
  const row = await store.finishCall(sid, {
    outcome: "lead",
    transcript: [{ role: "caller", text: "hi" }],
    carrier: { legalName: "X" },
  });
  const [sql, params] = callUpdate();
  expect(sql).toMatch(/ended_at IS NULL/);
  expect(params[0]).toBe(sid);
  expect(params).toContain("lead");
  expect(params).toContain(JSON.stringify([{ role: "caller", text: "hi" }]));
  expect(params).toContain(JSON.stringify({ legalName: "X" }));
  expect(row).toEqual({ call_sid: sid });
});

test("finishCall returns null when the call was already closed", async () => {
  pool.query.mockResolvedValue({ rows: [], rowCount: 0 });
  expect(await store.finishCall(sid, { outcome: "lead" })).toBeNull();
});

test("finishCall rejects an unknown outcome without querying", async () => {
  await expect(store.finishCall(sid, { outcome: "won" })).rejects.toThrow(
    /outcome/,
  );
  expect(pool.query).not.toHaveBeenCalled();
});

test("setStatus rejects unknown statuses without querying", async () => {
  expect(await store.setStatus(ws, sid, "deleted")).toBe(false);
  expect(pool.query).not.toHaveBeenCalled();
});

// An owner's scope: hides nothing here.
const ownerScope = { all: true, hidden: [], hiddenClients: [] };

test("setStatus reports whether a row in the workspace changed", async () => {
  pool.query.mockResolvedValueOnce({ rowCount: 1 });
  expect(await store.setStatus(ws, sid, "called", ownerScope)).toBe(true);
  expect(pool.query.mock.calls[0][1]).toEqual([
    ws,
    sid,
    "called",
    [],
    [],
    true,
    [],
  ]);
  pool.query.mockResolvedValueOnce({ rowCount: 0 });
  expect(await store.setStatus(ws, sid, "called")).toBe(false);
});

test("countAgentCalls counts one caller's calls to one profile", async () => {
  pool.query.mockResolvedValue({ rows: [{ count: "2" }] });
  expect(await store.countAgentCalls("+15551230001", profileId)).toBe(2);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/agent_profile_id = \$2/);
  expect(params).toEqual(["+15551230001", profileId, 24]);
  await store.countAgentCalls("+15551230001", profileId, 6);
  expect(pool.query.mock.calls[1][1]).toEqual(["+15551230001", profileId, 6]);
});

test("listOpenOutboundCalls reads one workspace's unfinished calls from the last hour", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }] });
  expect(await store.listOpenOutboundCalls(ws)).toEqual([{ call_sid: sid }]);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/c\.workspace_id = \$1/);
  expect(sql).toMatch(/c\.direction = 'outbound'/);
  expect(sql).toMatch(/c\.ended_at IS NULL/);
  expect(sql).toMatch(/c\.started_at >= now\(\) - interval '1 hour'/);
  expect(sql).toMatch(/phone_contacts/);
  expect(params).toEqual([ws]);
});

// Two contacts may share a number. Every lookup picks the same one, in the
// order the Contacts list shows them, so the drawer and the agent agree.
test("findContact picks a number's contact in the Contacts list order", async () => {
  pool.query.mockResolvedValue({
    rows: [{ name: "Ann", notes: "n", contact_type: "driver" }],
  });
  expect(await store.findContact(ws, "+15551230009")).toEqual({
    name: "Ann",
    notes: "n",
    contact_type: "driver",
  });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/SELECT name, notes, contact_type FROM phone_contacts/);
  expect(sql).toMatch(/ORDER BY lower\(name\), id\s+LIMIT 1/);
  expect(params).toEqual([ws, "+15551230009"]);
});

test("listOpenOutboundCalls names the person in the same contact order", async () => {
  pool.query.mockResolvedValue({ rows: [] });
  await store.listOpenOutboundCalls(ws);
  expect(pool.query.mock.calls[0][0]).toMatch(
    /ORDER BY lower\(pc\.name\), pc\.id LIMIT 1/,
  );
});

test("listCalls hides calls still in progress and reports stale ones as failed", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }] });
  expect(await store.listCalls(ws, ownerScope)).toEqual([{ call_sid: sid }]);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/ended_at IS NOT NULL OR (c\.)?started_at < now\(\) - /);
  expect(sql).toMatch(/COALESCE\((c\.)?outcome, 'failed'\) AS outcome/);
  expect(params).toEqual([ws, 50, [], [], true, []]);
});

test("every lead query follows the dialed line's visibility", async () => {
  pool.query.mockResolvedValue({ rows: [{ count: "0" }], rowCount: 0 });
  const member = { all: false, clientPrefix: "client:uabc_", visible: ["+1"] };
  await store.listCalls(ws, member);
  await store.countNew(ws, member);
  await store.setStatus(ws, sid, "called", member);
  for (const [sql, params] of pool.query.mock.calls) {
    expect(sql).toMatch(
      /FROM call_logs vc WHERE vc\.call_sid = c\.call_sid AND vc\.workspace_id = c\.workspace_id/,
    );
    expect(sql).toMatch(/vc\.to_number/);
    // A lead with no call row: owners, or an outbound call whose placing
    // line is visible.
    expect(sql).toMatch(
      /ELSE c\.direction = 'outbound' AND c\.line_number IS NOT NULL\s+AND c\.line_number = ANY\(\$\d+::text\[\]\) END/,
    );
    expect(params.slice(-4)).toEqual(["client:uabc_", ["+1"], false, ["+1"]]);
  }
});

test("countNew counts unhandled calls that are owed a callback", async () => {
  pool.query.mockResolvedValue({ rows: [{ count: "4" }] });
  expect(await store.countNew(ws)).toBe(4);
  const sql = pool.query.mock.calls[0][0];
  expect(sql).toMatch(/status = 'new'/);
  for (const outcome of ["lead", "not_a_lead", "failed"])
    expect(sql).toMatch(new RegExp(`outcome IN \\([^)]*'${outcome}'`));
});

test("countNew also counts a call that was never closed, as the list shows it", async () => {
  pool.query.mockResolvedValue({ rows: [{ count: "1" }] });
  await store.countNew(ws);
  expect(pool.query.mock.calls[0][0]).toMatch(
    /outcome IS NULL AND (c\.)?started_at < now\(\) - interval '15 minutes'/,
  );
});

test("updateSummary fills in a saved call without reopening it", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }], rowCount: 1 });
  const row = await store.updateSummary(sid, {
    outcome: "not_a_lead",
    callerName: "Dana",
    summary: "Broker.",
    script: { opener: "Hi" },
    details: { interest: "low" },
  });
  const [sql, params] = callUpdate();
  expect(sql).toMatch(/UPDATE receptionist_calls/);
  expect(sql).toMatch(/ended_at IS NOT NULL/);
  expect(sql).not.toMatch(/transcript =/);
  expect(params[0]).toBe(sid);
  expect(params).toContain("not_a_lead");
  expect(params).toContain(JSON.stringify({ opener: "Hi" }));
  expect(row).toEqual({ call_sid: sid });
});

test("discardCall removes only a call that never started", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.discardCall(sid);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/DELETE FROM receptionist_calls/);
  expect(sql).toMatch(/ended_at IS NULL/);
  expect(params).toEqual([sid]);
});

test("saveCosts records usage and both cost figures on the call", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  const usage = [{ model: "claude-opus-5-5", speed: "fast", requests: 7 }];
  await store.saveCosts(sid, { usage, claudeCost: 0.2134, relayCost: 0.14 });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/UPDATE receptionist_calls/);
  expect(sql).toMatch(/usage = \$2::jsonb/);
  expect(sql).toMatch(/WHERE call_sid = \$1/);
  expect(params).toEqual([sid, JSON.stringify(usage), 0.2134, 0.14]);
});

test("saveCosts stores unknown costs as null", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.saveCosts(sid, { usage: [], claudeCost: null, relayCost: null });
  expect(pool.query.mock.calls[0][1]).toEqual([sid, "[]", null, null]);
});

test("new outcomes are accepted", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }], rowCount: 1 });
  for (const outcome of [
    "message",
    "urgent",
    "support_request",
    "not_support",
    "prospect",
  ]) {
    expect(store.OUTCOMES).toContain(outcome);
    await expect(store.finishCall(sid, { outcome })).resolves.toEqual({
      call_sid: sid,
    });
    await expect(store.updateSummary(sid, { outcome })).resolves.toEqual({
      call_sid: sid,
    });
  }
});

test("listCalls returns the agent's persona", async () => {
  pool.query.mockResolvedValue({ rows: [] });
  await store.listCalls(ws);
  const [sql] = pool.query.mock.calls[0];
  // A left join, so calls from before agent profiles still list.
  expect(sql).toMatch(/LEFT JOIN agent_profiles/);
  expect(sql).toMatch(/\.kind AS agent_kind/);
  expect(sql).toMatch(/\.persona_name AS agent_persona_name/);
  // Only a profile from the call's own workspace names the agent.
  expect(sql).toMatch(/\.workspace_id = c\.workspace_id/);
});

test("listCalls names who placed an AI call, and the person's saved contact", async () => {
  pool.query.mockResolvedValue({ rows: [] });
  await store.listCalls(ws);
  const [sql] = pool.query.mock.calls[0];
  expect(sql).toMatch(/LEFT JOIN app_users pu ON pu\.id = c\.placed_by/);
  expect(sql).toMatch(/AS placed_by_name/);
  // The same contact every other lookup of the number picks; outbound only.
  expect(sql).toMatch(
    /pc\.workspace_id = c\.workspace_id AND pc\.phone = c\.from_number\s+ORDER BY lower\(pc\.name\), pc\.id LIMIT 1\)\s+END AS person_name/,
  );
  expect(sql).toMatch(/CASE WHEN c\.direction = 'outbound' THEN/);
});

test("countNew counts the new kinds' messages too", async () => {
  pool.query.mockResolvedValue({ rows: [{ count: "0" }] });
  await store.countNew(ws);
  const sql = pool.query.mock.calls[0][0];
  for (const outcome of ["message", "urgent", "support_request", "prospect"])
    expect(sql).toContain(`'${outcome}'`);
  expect(sql).not.toContain("'not_support'");
});

test("setAnsweredBy records the verdict on an outbound call of the workspace only", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.setAnsweredBy(sid, "machine_end_beep", ws);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/SET answered_by = \$2/);
  expect(sql).toMatch(/workspace_id = \$3/);
  expect(sql).toMatch(/direction = 'outbound'/);
  expect(params).toEqual([sid, "machine_end_beep", ws]);
});

test("a member who may see the agent's line sees its outbound call", async () => {
  pool.query.mockResolvedValue({ rows: [] });
  const member = { all: false, clientPrefix: null, visible: ["+15550000001"] };
  await store.listCalls(ws, member);
  const [sql, params] = pool.query.mock.calls[0];
  // The agent's line is the call row's from_number when outbound, its
  // to_number when inbound; the params are the same visible lines.
  expect(sql).toMatch(
    /CASE WHEN c\.direction = 'outbound' THEN vc\.from_number ELSE vc\.to_number END/,
  );
  expect(params.slice(-4)).toEqual([
    null,
    ["+15550000001"],
    false,
    ["+15550000001"],
  ]);
});

test("saveMemorySnapshot stores the memory an inbound agent used on its call", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.saveMemorySnapshot(sid, "<history>\nx\n</history>");
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(
    /UPDATE receptionist_calls SET memory_snapshot = \$2 WHERE call_sid = \$1/,
  );
  expect(params).toEqual([sid, "<history>\nx\n</history>"]);
});

test("startOutboundCall records the line the call was placed from", async () => {
  pool.query.mockResolvedValue({ rowCount: 1 });
  await store.startOutboundCall({
    callSid: sid,
    workspaceId: ws,
    connectionId: "conn-1",
    to: "+15551230009",
    lineNumber: "+15550000001",
  });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/placed_by, line_number\)/);
  expect(sql).toMatch(/\$10\)/);
  expect(params[3]).toBe("+15551230009");
  expect(params[9]).toBe("+15550000001");
});

test("getAiCall reads a call of either direction by its SID", async () => {
  pool.query.mockResolvedValue({ rows: [{ call_sid: sid }] });
  expect(await store.getAiCall(sid)).toEqual({ call_sid: sid });
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).not.toMatch(/direction/);
  expect(params).toEqual([sid]);
  pool.query.mockResolvedValue({ rows: [] });
  expect(await store.getAiCall(sid)).toBeNull();
});

test("callLine reads the line from the call's call_logs row, or null", async () => {
  pool.query.mockResolvedValue({ rows: [{ line: "+15550000001" }] });
  expect(await store.callLine(sid, ws, "inbound")).toBe("+15550000001");
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).toMatch(/FROM call_logs/);
  expect(sql).toMatch(/workspace_id = \$2/);
  expect(params).toEqual([sid, ws, "inbound"]);
  pool.query.mockResolvedValue({ rows: [] });
  expect(await store.callLine(sid, ws, "outbound")).toBeNull();
});
