const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(path.join(__dirname, "../frontend/src/speechNote.mjs"), "utf8")
  .replace(/export (function|const)/g, "$1");
const { joinNote, speechSupported } = vm.runInNewContext(
  `${source}\n({ joinNote, speechSupported })`,
);

describe("joinNote", () => {
  test("joins typed and spoken with one space", () => {
    expect(joinNote("Offer", "Tuesday at 9")).toBe("Offer Tuesday at 9");
  });
  test("trims, and an empty typed side leaves just the spoken text", () => {
    expect(joinNote("", " hi ")).toBe("hi");
  });
  test("nothing spoken leaves the typed text", () => {
    expect(joinNote("x", "")).toBe("x");
  });
  test("the result is capped at the limit", () => {
    expect(joinNote("a".repeat(998), "bcdef", 1000)).toHaveLength(1000);
  });
});

describe("speechSupported", () => {
  test("true for the prefixed constructor", () => {
    expect(speechSupported({ webkitSpeechRecognition: function () {} })).toBe(
      true,
    );
  });
  test("false when neither exists", () => {
    expect(speechSupported({})).toBe(false);
    expect(speechSupported(undefined)).toBe(false);
  });
});
