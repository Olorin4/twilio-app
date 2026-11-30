/* Signed client for outreach's internal sales-context routes. The signature
is request signature v2 (the canonical string is outreach's iwCanonicalV2,
with empty actor fields). Phone numbers are never logged or put in an error
message. */

const crypto = require("crypto");
const { getConfig } = require("../receptionist/config");

const DEFAULT_TIMEOUT_MS = 6000;

function signV2({ secret, method, pathAndQuery, rawBody, nonce, unixSeconds }) {
  const canonical = [
    String(unixSeconds),
    String(method).toUpperCase(),
    pathAndQuery,
    "", // actor id
    "", // actor email
    crypto
      .createHash("sha256")
      .update(rawBody || "")
      .digest("hex"),
    nonce,
  ].join("\n");
  const mac = crypto
    .createHmac("sha256", secret)
    .update(canonical)
    .digest("hex");
  return `t=${unixSeconds},v2=${mac}`;
}

async function request(method, pathAndQuery, rawBody, timeoutMs) {
  const { url, token, secret } = getConfig().outreachContext;
  if (!url || !token || !secret) throw new Error("outreach not configured");
  const nonce = crypto.randomBytes(16).toString("hex");
  const headers = {
    Authorization: `Bearer ${token}`,
    "X-IW-Nonce": nonce,
    "X-IW-Signature": signV2({
      secret,
      method,
      pathAndQuery,
      rawBody,
      nonce,
      unixSeconds: Math.floor(Date.now() / 1000),
    }),
  };
  if (method === "POST") headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(url.replace(/\/+$/, "") + pathAndQuery, {
      method,
      headers,
      body: method === "POST" ? rawBody : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error && (error.name === "TimeoutError" || error.name === "AbortError"))
      throw new Error("outreach timeout");
    throw new Error("outreach unreachable");
  }
  if (!response.ok) throw new Error(`outreach ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error("outreach unreadable");
  }
}

function fetchContext(phone, { stageOnly = false, timeoutMs } = {}) {
  // The "+" must go out as %2B, or the server reads it as a space.
  const query = `phone=${encodeURIComponent(phone)}${stageOnly ? "&stageOnly=1" : ""}`;
  return request(
    "GET",
    `/internal/sales/context?${query}`,
    "",
    timeoutMs || DEFAULT_TIMEOUT_MS,
  );
}

async function fetchStages(phones, { timeoutMs } = {}) {
  const body = await request(
    "POST",
    "/internal/sales/context/stages",
    JSON.stringify({ phones }),
    timeoutMs || DEFAULT_TIMEOUT_MS,
  );
  return body.results;
}

module.exports = { signV2, fetchContext, fetchStages };
