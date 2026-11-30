const fs = require("fs");
const vm = require("vm");
const path = require("path");
const read = (name) =>
  fs
    .readFileSync(path.join(__dirname, "../frontend/src", name), "utf8")
    .replace(/^import .*;$/gm, "")
    .replace(/export (function|const)/g, "$1");
// liveCalls.mjs imports from aiCall.mjs; load both into one context.
const { liveRowLabel, elapsed } = vm.runInNewContext(
  `${read("aiCall.mjs")}\n${read("liveCalls.mjs")}\n({ liveRowLabel, elapsed })`,
);

const call = {
  callSid: "CA1",
  direction: "inbound",
  personaName: "Jack",
  line: "+18178653016",
  other: "+15125550123",
  personName: "Dana",
  startedAt: "2026-11-30T12:00:00Z",
};

describe("liveRowLabel", () => {
  test("uses ↙ for inbound and ↗ for outbound", () => {
    expect(liveRowLabel(call)).toEqual({
      arrow: "↙",
      agent: "Jack",
      person: "Dana",
      line: "+1 817 865 3016",
    });
    expect(liveRowLabel({ ...call, direction: "outbound" }).arrow).toBe("↗");
  });

  test("falls back to the number when there is no name", () => {
    expect(liveRowLabel({ ...call, personName: null }).person).toBe(
      "+15125550123",
    );
  });
});

describe("elapsed", () => {
  test("gives 2:14 for 134 s", () => {
    const start = Date.parse(call.startedAt);
    expect(elapsed(call.startedAt, start + 134000)).toBe("2:14");
  });
});
