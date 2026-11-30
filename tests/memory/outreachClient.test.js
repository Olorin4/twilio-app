const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  signV2,
  fetchContext,
  fetchStages,
} = require("../../src/memory/outreachClient");

const NONCE = "0123456789abcdef0123456789abcdef";
const hex = (value) => crypto.createHash("sha256").update(value).digest("hex");
const mac = (secret, canonical) =>
  crypto.createHmac("sha256", secret).update(canonical).digest("hex");

const ENV = {
  OUTREACH_CONTEXT_URL: "https://outreach.example",
  OUTREACH_CONTEXT_TOKEN: "tok-123",
  OUTREACH_CONTEXT_SIGNING_SECRET: "test-secret",
};

describe("outreach client", () => {
  const saved = { ...process.env };
  beforeEach(() => Object.assign(process.env, ENV));
  afterEach(() => {
    process.env = { ...saved };
    jest.restoreAllMocks();
  });

  test("signV2 matches a known vector", () => {
    // Produced by outreach's signIwRequestV2 for the same inputs.
    expect(
      signV2({
        secret: "test-secret",
        method: "get",
        pathAndQuery: "/internal/sales/context?phone=%2B15551234567",
        rawBody: "",
        nonce: NONCE,
        unixSeconds: 1764518400,
      }),
    ).toBe(
      "t=1764518400,v2=56af49debf5038700d897faf257483eca434ae8e1456ea8f2f1d1aafbcafc651",
    );
    expect(
      signV2({
        secret: "test-secret",
        method: "POST",
        pathAndQuery: "/internal/sales/context/stages",
        rawBody: '{"phones":["+15551234567"]}',
        nonce: NONCE,
        unixSeconds: 1764518400,
      }),
    ).toBe(
      "t=1764518400,v2=461159f9d9a49dfc724f40ef8764579ca8ed2e672864b6ed416b173658d6232a",
    );
  });

  test("signV2 follows the documented canonical string", () => {
    const canonical = [
      "1764518400",
      "GET",
      "/p?a=1",
      "",
      "",
      hex(""),
      NONCE,
    ].join("\n");
    expect(
      signV2({
        secret: "s",
        method: "GET",
        pathAndQuery: "/p?a=1",
        rawBody: "",
        nonce: NONCE,
        unixSeconds: 1764518400,
      }),
    ).toBe(`t=1764518400,v2=${mac("s", canonical)}`);
  });

  test("fetchContext sends bearer, nonce and signature over GET path+query", async () => {
    const body = { found: false, asOf: "x", partial: false };
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockResolvedValue({ ok: true, status: 200, json: async () => body });
    const result = await fetchContext("+15551234567", { stageOnly: true });
    expect(result).toEqual(body);
    const [url, init] = fetchMock.mock.calls[0];
    const pq = "/internal/sales/context?phone=%2B15551234567&stageOnly=1";
    expect(url).toBe(`https://outreach.example${pq}`);
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe("Bearer tok-123");
    const nonce = init.headers["X-IW-Nonce"];
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    const m = /^t=(\d+),v2=([0-9a-f]{64})$/.exec(
      init.headers["X-IW-Signature"],
    );
    expect(m).not.toBeNull();
    const canonical = [m[1], "GET", pq, "", "", hex(""), nonce].join("\n");
    expect(m[2]).toBe(mac("test-secret", canonical));
    expect(init.signal).toBeDefined();
  });

  test("fetchStages signs the exact raw body it sends", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ phone: "+15551234567" }] }),
    });
    const result = await fetchStages(["+15551234567", "+15557654321"]);
    expect(result).toEqual([{ phone: "+15551234567" }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://outreach.example/internal/sales/context/stages");
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json");
    const m = /^t=(\d+),v2=([0-9a-f]{64})$/.exec(
      init.headers["X-IW-Signature"],
    );
    const canonical = [
      m[1],
      "POST",
      "/internal/sales/context/stages",
      "",
      "",
      hex(init.body),
      init.headers["X-IW-Nonce"],
    ].join("\n");
    expect(m[2]).toBe(mac("test-secret", canonical));
    expect(JSON.parse(init.body)).toEqual({
      phones: ["+15551234567", "+15557654321"],
    });
  });

  test("a fresh nonce is used for every request", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ found: false }),
    });
    await fetchContext("+15551234567");
    await fetchContext("+15551234567");
    const [a, b] = fetchMock.mock.calls.map(
      (call) => call[1].headers["X-IW-Nonce"],
    );
    expect(a).not.toBe(b);
  });

  test.each([
    ["http://outreach:3012/", "/internal/sales/context?phone=%2B15551234567"],
    ["https://host/api", "/api/internal/sales/context?phone=%2B15551234567"],
    ["https://host/api/", "/api/internal/sales/context?phone=%2B15551234567"],
  ])("signs the path actually requested for base %s", async (base, signed) => {
    process.env.OUTREACH_CONTEXT_URL = base;
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ found: false }),
    });
    await fetchContext("+15551234567");
    const [url, init] = fetchMock.mock.calls[0];
    const requested = new URL(url);
    expect(requested.pathname + requested.search).toBe(signed);
    const m = /^t=(\d+),v2=([0-9a-f]{64})$/.exec(
      init.headers["X-IW-Signature"],
    );
    const canonical = [
      m[1],
      "GET",
      signed,
      "",
      "",
      hex(""),
      init.headers["X-IW-Nonce"],
    ].join("\n");
    expect(m[2]).toBe(mac("test-secret", canonical));
  });

  test.each([null, [], { partial: false }, { found: "yes" }, "text"])(
    "fetchContext rejects an unreadable body %j",
    async (body) => {
      jest
        .spyOn(global, "fetch")
        .mockResolvedValue({ ok: true, status: 200, json: async () => body });
      await expect(fetchContext("+15551234567")).rejects.toThrow(
        "outreach unreadable",
      );
    },
  );

  test.each([null, {}, { results: {} }, { results: "x" }])(
    "fetchStages rejects an unreadable body %j",
    async (body) => {
      jest
        .spyOn(global, "fetch")
        .mockResolvedValue({ ok: true, status: 200, json: async () => body });
      await expect(fetchStages(["+15551234567"])).rejects.toThrow(
        "outreach unreadable",
      );
    },
  );

  test("a non-200 answer rejects with the status", async () => {
    jest
      .spyOn(global, "fetch")
      .mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    await expect(fetchContext("+15551234567")).rejects.toThrow("outreach 503");
  });

  test("times out", async () => {
    jest.spyOn(global, "fetch").mockImplementation(
      (url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = init.signal.reason?.name || "AbortError";
            reject(error);
          });
        }),
    );
    await expect(
      fetchContext("+15551234567", { timeoutMs: 20 }),
    ).rejects.toThrow("outreach timeout");
  });

  test("a network failure rejects without leaking the phone", async () => {
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new Error("connect ECONNREFUSED +15551234567"));
    const error = await fetchContext("+15551234567").catch((e) => e);
    expect(error.message).toBe("outreach unreachable");
  });

  test("rejects when not configured, without calling out", async () => {
    delete process.env.OUTREACH_CONTEXT_TOKEN;
    const fetchMock = jest.spyOn(global, "fetch");
    await expect(fetchContext("+15551234567")).rejects.toThrow(
      "outreach not configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("the shared fixture has the fields buildMemory reads", () => {
    const fixture = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          "../../docs/contracts/fixtures/sales.context.v1.json",
        ),
        "utf8",
      ),
    );
    expect(fixture).toEqual(
      expect.objectContaining({
        found: true,
        asOf: expect.any(String),
        partial: false,
      }),
    );
    expect(Object.keys(fixture.party)).toEqual(
      expect.arrayContaining(["name", "company", "mc", "usdot", "email"]),
    );
    expect(Object.keys(fixture.opportunity)).toEqual(
      expect.arrayContaining([
        "stage",
        "nextAction",
        "nextActionDueAt",
        "owner",
      ]),
    );
    expect(fixture).toHaveProperty("onboarding");
    for (const a of fixture.activities)
      expect(Object.keys(a).sort()).toEqual(["at", "body", "kind"]);
    for (const e of fixture.emails)
      expect(Object.keys(e).sort()).toEqual(
        ["at", "from", "kind", "subject", "text"].sort(),
      );
  });
});
