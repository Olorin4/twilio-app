const { AREA_CODE_ZONES, isNonUsCanadaCode } = require("./areaCodes");

const NANP_REASON = "AI calls go only to US and Canada numbers.";
const UNKNOWN_ZONE = "America/New_York";

// Callee-local hours, inclusive. An unknown area code gets a later start so
// that, whichever US zone the callee is really in, it is never before 8 AM.
const KNOWN_HOURS = { first: 8, last: 20 };
const UNKNOWN_HOURS = { first: 11, last: 20 };

function callWindow(phone, now = new Date()) {
  const match = /^\+1(\d{3})\d{7}$/.exec(
    typeof phone === "string" ? phone : "",
  );
  if (!match) {
    return { allowed: false, zone: "", localTime: "", reason: NANP_REASON };
  }

  const known = AREA_CODE_ZONES[match[1]];
  if (!known && isNonUsCanadaCode(match[1])) {
    return { allowed: false, zone: "", localTime: "", reason: NANP_REASON };
  }
  const zone = known || UNKNOWN_ZONE;
  const hours = known ? KNOWN_HOURS : UNKNOWN_HOURS;

  // h23 keeps midnight as 0; the default hour cycle can print 24.
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  const localTime = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(now);

  const allowed = hour >= hours.first && hour <= hours.last;
  let reason = null;
  if (!allowed) {
    reason = known
      ? `It's ${localTime} for them. AI calls are allowed 8 AM–9 PM their time.`
      : "Unknown area code: AI calls are allowed 11 AM–9 PM Eastern.";
  }
  return { allowed, zone, localTime, reason };
}

module.exports = { callWindow };
