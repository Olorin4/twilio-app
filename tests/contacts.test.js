jest.mock("../src/db", () => ({ query: jest.fn() }));
const pool = require("../src/db");
const router = require("../src/contacts");
const { validate } = router;

function handler(method) {
  const layer = router.stack.find(
    (l) =>
      l.route &&
      l.route.path === (method === "post" ? "/" : "/:id") &&
      l.route.methods[method],
  );
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
const response = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});
const contact = { name: "Alex", phone: "+15551234567" };
const id = "123e4567-e89b-12d3-a456-426614174000";
const request = (body) => ({
  body,
  params: { id },
  is: () => true,
  workspace: { id: "ws-1" },
});
beforeEach(() => pool.query.mockReset());

test("normalizes a phone number and trims contact fields", () => {
  expect(
    validate({
      name: "  Alex Driver  ",
      phone: "+1 (555) 123-4567",
      company: "  Carrier  ",
    }).values,
  ).toEqual({
    name: "Alex Driver",
    phone: "+15551234567",
    company: "Carrier",
    email: "",
    notes: "",
  });
});

test.each([
  [{ name: "", phone: "+15551234567" }, "Name is required."],
  [
    { name: "Alex", phone: "5551234567" },
    "Enter a phone number with its country code, such as +15551234567.",
  ],
  [
    { name: "Alex", phone: "+15551234567", email: "invalid" },
    "Enter a valid email address.",
  ],
  [{ name: "Alex", phone: { value: "+15551234567" } }, "Invalid phone."],
])("rejects invalid contact input", (input, message) => {
  expect(validate(input).error).toBe(message);
});

test("POST with contactType driver inserts contact_type driver", async () => {
  pool.query.mockResolvedValue({ rows: [{ contact_type: "driver" }] });
  const res = response();
  await handler("post")(request({ ...contact, contactType: "driver" }), res);
  expect(pool.query.mock.calls[0][1]).toContain("driver");
  expect(res.status).toHaveBeenCalledWith(201);
});

test("POST without contactType inserts NULL", async () => {
  pool.query.mockResolvedValue({ rows: [{}] });
  await handler("post")(request(contact), response());
  expect(pool.query.mock.calls[0][1].at(-1)).toBeNull();
});

test.each(["dispatcher", 5])(
  "POST with contactType %p is 400",
  async (type) => {
    const res = response();
    await handler("post")(request({ ...contact, contactType: type }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Invalid contact type." });
    expect(pool.query).not.toHaveBeenCalled();
  },
);

test("PUT without a contactType key keeps the stored type", async () => {
  pool.query.mockResolvedValue({ rows: [{ contact_type: "broker" }] });
  const res = response();
  await handler("put")(request(contact), res);
  const params = pool.query.mock.calls[0][1];
  expect(params[7]).toBe(false);
  expect(res.json).toHaveBeenCalledWith({ contact_type: "broker" });
});

test.each([null, ""])("PUT with contactType %p clears it", async (type) => {
  pool.query.mockResolvedValue({ rows: [{ contact_type: null }] });
  await handler("put")(request({ ...contact, contactType: type }), response());
  const params = pool.query.mock.calls[0][1];
  expect(params[7]).toBe(true);
  expect(params[8]).toBeNull();
});

test("PUT with contactType broker sets it", async () => {
  pool.query.mockResolvedValue({ rows: [{ contact_type: "broker" }] });
  await handler("put")(
    request({ ...contact, contactType: "broker" }),
    response(),
  );
  const params = pool.query.mock.calls[0][1];
  expect(params[7]).toBe(true);
  expect(params[8]).toBe("broker");
});
