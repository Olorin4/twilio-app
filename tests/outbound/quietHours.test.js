const { callWindow } = require("../../src/outbound/quietHours");
const {
  AREA_CODE_ZONES,
  isNonUsCanadaCode,
} = require("../../src/outbound/areaCodes");

const NOT_NANP = "AI calls go only to US and Canada numbers.";

describe("callWindow", () => {
  test("blocks 2:15 AM Pacific for a 760 number", () => {
    const r = callWindow("+17605551234", new Date("2026-12-01T10:15:00Z"));
    expect(r).toEqual({
      allowed: false,
      zone: "America/Los_Angeles",
      localTime: "2:15 AM",
      reason:
        "It's 2:15 AM for them. AI calls are allowed 8 AM–9 PM their time.",
    });
  });

  test("allows 9 AM Pacific", () => {
    const r = callWindow("+17605551234", new Date("2026-12-01T17:00:00Z"));
    expect(r.allowed).toBe(true);
    expect(r.reason).toBeNull();
    expect(r.localTime).toBe("9:00 AM");
  });

  test("rejects non US/Canada numbers", () => {
    const r = callWindow("+447700900000", new Date("2026-12-01T17:00:00Z"));
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(NOT_NANP);
  });

  test("rejects malformed input", () => {
    for (const bad of ["", null, undefined, "7605551234", "+1760555123"]) {
      expect(callWindow(bad).allowed).toBe(false);
      expect(callWindow(bad).reason).toBe(NOT_NANP);
    }
  });

  test("unknown area code uses 11 AM-9 PM Eastern", () => {
    const early = callWindow("+14645551234", new Date("2026-12-01T15:00:00Z"));
    expect(early.allowed).toBe(false);
    expect(early.zone).toBe("America/New_York");
    expect(early.reason).toBe(
      "Unknown area code: AI calls are allowed 11 AM–9 PM Eastern.",
    );
    expect(
      callWindow("+14645551234", new Date("2026-12-01T16:00:00Z")).allowed,
    ).toBe(true);
  });

  test("toll-free is unknown", () => {
    expect(AREA_CODE_ZONES["800"]).toBeUndefined();
  });

  test("9:00 PM is blocked, 8:59 PM is allowed", () => {
    // 21:00 and 20:59 Eastern in December are 02:00Z and 01:59Z.
    expect(
      callWindow("+12125551234", new Date("2026-12-02T02:00:00Z")).allowed,
    ).toBe(false);
    expect(
      callWindow("+12125551234", new Date("2026-12-02T01:59:00Z")).allowed,
    ).toBe(true);
  });

  test("8:00 AM is allowed, 7:59 AM is blocked", () => {
    expect(
      callWindow("+12125551234", new Date("2026-12-01T13:00:00Z")).allowed,
    ).toBe(true);
    expect(
      callWindow("+12125551234", new Date("2026-12-01T12:59:00Z")).allowed,
    ).toBe(false);
  });

  test("special zones", () => {
    const z = (n) => AREA_CODE_ZONES[n];
    expect(z("907")).toBe("America/Anchorage");
    expect(z("808")).toBe("Pacific/Honolulu");
    expect(z("787")).toBe("America/Puerto_Rico");
    expect(z("939")).toBe("America/Puerto_Rico");
    expect(z("709")).toBe("America/St_Johns");
    expect(z("902")).toBe("America/Halifax");
    expect(z("928")).toBe("America/Phoenix");
    expect(z("416")).toBe("America/Toronto");
  });

  test("table is well formed", () => {
    for (const [code, zone] of Object.entries(AREA_CODE_ZONES)) {
      expect(code).toMatch(/^[2-9]\d\d$/);
      expect(
        () => new Intl.DateTimeFormat("en-US", { timeZone: zone }),
      ).not.toThrow();
    }
    expect(Object.keys(AREA_CODE_ZONES).length).toBeGreaterThan(380);
  });

  test("non-US/Canada and non-geographic codes are refused", () => {
    const noon = new Date("2026-12-01T17:00:00Z");
    for (const num of [
      "+18765551234",
      "+19005551234",
      "+18005551234",
      "+10125551234",
      "+11235551234",
      "+14115551234",
      "+15005551234",
    ]) {
      const r = callWindow(num, noon);
      expect(r.allowed).toBe(false);
      expect(r.reason).toBe(NOT_NANP);
    }
  });

  test("unmapped, not-denied codes use the Eastern rule", () => {
    expect(
      callWindow("+14645551234", new Date("2026-12-01T17:00:00Z")).allowed,
    ).toBe(true);
    expect(
      callWindow("+14645551234", new Date("2026-12-01T15:00:00Z")).allowed,
    ).toBe(false);
  });

  test("867 uses the unknown rule", () => {
    expect(AREA_CODE_ZONES["867"]).toBeUndefined();
    const r = callWindow("+18675551234", new Date("2026-12-01T15:00:00Z"));
    expect(r.zone).toBe("America/New_York");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe(
      "Unknown area code: AI calls are allowed 11 AM–9 PM Eastern.",
    );
  });

  test("346 is Central", () => {
    expect(AREA_CODE_ZONES["346"]).toBe("America/Chicago");
  });

  test("pattern-denied ranges are refused", () => {
    const noon = new Date("2026-12-01T17:00:00Z");
    for (const code of [
      "822",
      "880",
      "889",
      "999",
      "555",
      "522",
      "877",
      "529",
    ]) {
      const r = callWindow(`+1${code}5551234`, noon);
      expect(r.allowed).toBe(false);
      expect(r.reason).toBe(NOT_NANP);
    }
  });

  test("possible new geographic codes keep the Eastern rule", () => {
    const early = new Date("2026-12-01T15:00:00Z");
    for (const code of ["464", "327", "730"]) {
      const r = callWindow(`+1${code}5551234`, early);
      expect(r.zone).toBe("America/New_York");
      expect(r.reason).toMatch(/^Unknown area code/);
    }
  });

  test("no table code matches the denylist", () => {
    const overlap = Object.keys(AREA_CODE_ZONES).filter(isNonUsCanadaCode);
    expect(overlap).toEqual([]);
  });
});
