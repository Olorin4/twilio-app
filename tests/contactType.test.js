const fs = require("fs");
const vm = require("vm");
const path = require("path");
const source = fs
  .readFileSync(path.join(__dirname, "../frontend/src/contactType.mjs"), "utf8")
  .replace(/export (function|const)/g, "$1");
const { CONTACT_TYPES, contactTypeLabel, contactTypeBody } = vm.runInNewContext(
  `${source}\n({ CONTACT_TYPES, contactTypeLabel, contactTypeBody })`,
);

describe("contact type helpers", () => {
  test("labels the stored values and leaves anything else blank", () => {
    expect(contactTypeLabel("driver")).toBe("Driver");
    expect(contactTypeLabel("broker")).toBe("Broker");
    expect(contactTypeLabel(null)).toBe("");
    expect(contactTypeLabel("")).toBe("");
  });

  test("the request body is the value, or null to clear", () => {
    expect(contactTypeBody("")).toBeNull();
    expect(contactTypeBody("broker")).toBe("broker");
    expect(contactTypeBody("driver")).toBe("driver");
  });

  test("offers None, Driver and Broker in that order", () => {
    expect(CONTACT_TYPES.map((type) => type.label)).toEqual([
      "None",
      "Driver",
      "Broker",
    ]);
  });
});
