const crypto = require("crypto");

// Single-use, short-lived tickets that authorize a listen-in socket. The
// payload says what the ticket is for; consuming it removes it.

function createTickets({ ttlMs = 30_000, now = Date.now } = {}) {
  const live = new Map();

  function issue(payload) {
    const t = now();
    // Prune here so abandoned tickets cannot pile up.
    for (const [key, entry] of live) {
      if (entry.expiresAt <= t) live.delete(key);
    }
    const ticket = crypto.randomBytes(32).toString("hex");
    live.set(ticket, { payload, expiresAt: t + ttlMs });
    return ticket;
  }

  function consume(ticket) {
    if (typeof ticket !== "string") return null;
    const entry = live.get(ticket);
    if (!entry) return null;
    live.delete(ticket);
    return entry.expiresAt > now() ? entry.payload : null;
  }

  function size() {
    return live.size;
  }

  return { issue, consume, size };
}

// The app's two instances: tickets the listen route issues to a tab, and the
// secrets a listen fork carries to prove the Twilio socket is ours.
const listenTickets = createTickets();
const forkSecrets = createTickets();

module.exports = { createTickets, listenTickets, forkSecrets };
