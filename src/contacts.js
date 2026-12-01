const { Router } = require("express");
const { randomUUID } = require("crypto");
const pool = require("./db");
const { IRON_WING_WORKSPACE_ID } = require("./workspaceContext");
const { lineScope } = require("./visibility");
const {
  contactTimeline,
  parseInput: parseTimelineInput,
  TimelineInputError,
} = require("./timeline");
const { getOutreachContext } = require("./memory/outreachContext");
const workspaceId = (req) => req.workspace?.id || IRON_WING_WORKSPACE_ID;

const router = Router();
const columns =
  "id, name, phone, company, email, notes, contact_type, created_at, updated_at";
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "Enter contact details." };
  const limits = {
    name: 120,
    phone: 32,
    company: 120,
    email: 254,
    notes: 2000,
  };
  const values = {};
  for (const [key, max] of Object.entries(limits)) {
    if (body[key] !== undefined && typeof body[key] !== "string")
      return { error: `Invalid ${key}.` };
    values[key] = (body[key] || "").trim();
    if (values[key].length > max) return { error: `${key} is too long.` };
  }
  values.phone = values.phone.replace(/[\s().-]/g, "");
  if (!values.name) return { error: "Name is required." };
  if (!/^\+[1-9]\d{7,14}$/.test(values.phone))
    return {
      error:
        "Enter a phone number with its country code, such as +15551234567.",
    };
  if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
    return { error: "Enter a valid email address." };
  // undefined = key absent (keep the stored type); null = clear it.
  const type = body.contactType;
  if (type === undefined) values.contactType = undefined;
  else if (type === null || type === "") values.contactType = null;
  else if (type === "driver" || type === "broker") values.contactType = type;
  else return { error: "Invalid contact type." };
  return { values };
}

function sendError(res, error) {
  if (error.code === "42P01")
    return res
      .status(503)
      .json({ error: "Contacts storage is not set up yet." });
  console.error("Contacts operation failed:", error.message);
  return res.status(500).json({ error: "Could not save or load contacts." });
}

router.get("/", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${columns} FROM phone_contacts WHERE workspace_id = $1 ORDER BY lower(name), id`,
      [workspaceId(req)],
    );
    return res.json(result.rows);
  } catch (error) {
    return sendError(res, error);
  }
});

/* One caller's history in this workspace, as the viewer may see it. Every
input is checked before anything is read, so a caller that is not a phone
number (anonymous, client:, spaces) is a 400 with no query. */
router.get("/:phone/timeline", async (req, res) => {
  const input = {
    phone: req.params.phone,
    cursor: req.query?.cursor,
    limit: req.query?.limit,
  };
  try {
    parseTimelineInput(input);
  } catch (error) {
    if (error instanceof TimelineInputError)
      return res.status(400).json({ error: error.message });
    throw error;
  }
  try {
    const id = workspaceId(req);
    const scope = await lineScope(req.user, id);
    return res.json(
      await contactTimeline({ scope, workspaceId: id, ...input }),
    );
  } catch (error) {
    console.error("Contact timeline failed:", error.code || error.message);
    return res.status(500).json({ error: "Could not load the timeline." });
  }
});

/* What the outreach system knows about this number, the same context the AI
agents get. Owners only. The kept copy answers at once; ?fresh=1 asks
outreach (6 s) and falls back to the kept copy. */
router.get("/:phone/outreach", async (req, res) => {
  if (req.user?.role !== "owner")
    return res.status(403).json({ error: "Only an owner can see this." });
  if (!/^\+[1-9]\d{7,14}$/.test(req.params.phone || ""))
    return res.status(400).json({ error: "Enter a phone number." });
  try {
    const fresh = req.query?.fresh === "1";
    return res.json(
      await getOutreachContext(workspaceId(req), req.params.phone, {
        fresh,
        timeoutMs: 6000,
      }),
    );
  } catch (error) {
    console.error("Contact outreach failed:", error.code || error.message);
    return res.status(500).json({ error: "Could not load outreach." });
  }
});

router.post("/", async (req, res) => {
  if (!req.is("application/json"))
    return res.status(415).json({ error: "JSON is required." });
  const { values, error } = validate(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const result = await pool.query(
      `INSERT INTO phone_contacts (id, name, phone, company, email, notes, workspace_id, contact_type) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${columns}`,
      [
        randomUUID(),
        values.name,
        values.phone,
        values.company,
        values.email,
        values.notes,
        workspaceId(req),
        values.contactType ?? null,
      ],
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return sendError(res, err);
  }
});

router.put("/:id", async (req, res) => {
  if (!idPattern.test(req.params.id))
    return res.status(400).json({ error: "Invalid contact ID." });
  if (!req.is("application/json"))
    return res.status(415).json({ error: "JSON is required." });
  const { values, error } = validate(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const result = await pool.query(
      `UPDATE phone_contacts SET name = $2, phone = $3, company = $4, email = $5, notes = $6, contact_type = CASE WHEN $8 THEN $9 ELSE contact_type END, updated_at = now() WHERE id = $1 AND workspace_id = $7 RETURNING ${columns}`,
      [
        req.params.id,
        values.name,
        values.phone,
        values.company,
        values.email,
        values.notes,
        workspaceId(req),
        values.contactType !== undefined,
        values.contactType ?? null,
      ],
    );
    return result.rows.length
      ? res.json(result.rows[0])
      : res.status(404).json({ error: "Contact not found." });
  } catch (err) {
    return sendError(res, err);
  }
});

router.delete("/:id", async (req, res) => {
  if (!idPattern.test(req.params.id))
    return res.status(400).json({ error: "Invalid contact ID." });
  try {
    const result = await pool.query(
      "DELETE FROM phone_contacts WHERE id = $1 AND workspace_id = $2 RETURNING id",
      [req.params.id, workspaceId(req)],
    );
    return result.rows.length
      ? res.sendStatus(204)
      : res.status(404).json({ error: "Contact not found." });
  } catch (error) {
    return sendError(res, error);
  }
});

module.exports = router;
module.exports.validate = validate;
