jest.mock("../src/db", () => ({ query: jest.fn() }));
jest.mock("../src/memory/outreachContext", () => ({
  getOutreachContext: jest.fn(),
}));
const { getOutreachContext } = require("../src/memory/outreachContext");
const router = require("../src/contacts");

function handler() {
  const layer = router.stack.find(
    (l) =>
      l.route && l.route.path === "/:phone/outreach" && l.route.methods.get,
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
const response = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});
const req = (role, query = {}, phone = "+15551234567") => ({
  user: { role },
  params: { phone },
  query,
  workspace: { id: "ws-1" },
});

beforeEach(() => getOutreachContext.mockReset());

test("an owner gets the kept copy without calling outreach", async () => {
  const kept = { context: { found: true }, stale: false, fetchedAt: "t" };
  getOutreachContext.mockResolvedValue(kept);
  const res = response();
  await handler()(req("owner"), res);
  expect(getOutreachContext).toHaveBeenCalledWith("ws-1", "+15551234567", {
    fresh: false,
    timeoutMs: 6000,
  });
  expect(res.json).toHaveBeenCalledWith(kept);
});

test("fresh=1 asks for a fresh fetch", async () => {
  getOutreachContext.mockResolvedValue({ context: null });
  await handler()(req("owner", { fresh: "1" }), response());
  expect(getOutreachContext).toHaveBeenCalledWith(
    "ws-1",
    "+15551234567",
    expect.objectContaining({ fresh: true, timeoutMs: 6000 }),
  );
});

test("a member gets 403 and nothing is read", async () => {
  const res = response();
  await handler()(req("member"), res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(getOutreachContext).not.toHaveBeenCalled();
});

test("a phone that is not a number is a 400", async () => {
  const res = response();
  await handler()(req("owner", {}, "anonymous"), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(getOutreachContext).not.toHaveBeenCalled();
});

test("a failure is a 500 without details", async () => {
  getOutreachContext.mockRejectedValue(new Error("secret detail"));
  const res = response();
  await handler()(req("owner"), res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(JSON.stringify(res.json.mock.calls)).not.toContain("secret");
});
