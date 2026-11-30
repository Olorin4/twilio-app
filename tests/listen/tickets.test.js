const { createTickets } = require("../../src/listen/tickets");

describe("tickets", () => {
  test("a ticket is 32 random bytes in hex and is consumed once", () => {
    const tickets = createTickets();
    const t = tickets.issue({ callSid: "CA1" });
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(tickets.consume(t)).toEqual({ callSid: "CA1" });
    expect(tickets.consume(t)).toBeNull();
  });

  test("a ticket expires after ttlMs", () => {
    let t0 = 1000;
    const tickets = createTickets({ ttlMs: 30_000, now: () => t0 });
    const t = tickets.issue("x");
    t0 += 30_001;
    expect(tickets.consume(t)).toBeNull();
  });

  test("a ticket is valid right up to ttlMs", () => {
    let t0 = 1000;
    const tickets = createTickets({ ttlMs: 30_000, now: () => t0 });
    const t = tickets.issue("x");
    t0 += 29_999;
    expect(tickets.consume(t)).toBe("x");
  });

  test("an unknown or non-string ticket returns null", () => {
    const tickets = createTickets();
    expect(tickets.consume("nope")).toBeNull();
    expect(tickets.consume(undefined)).toBeNull();
    expect(tickets.consume({})).toBeNull();
  });

  test("expired tickets are pruned on issue", () => {
    let t0 = 0;
    const tickets = createTickets({ ttlMs: 10, now: () => t0 });
    tickets.issue("a");
    t0 = 100;
    tickets.issue("b");
    expect(tickets.size()).toBe(1);
  });
});
