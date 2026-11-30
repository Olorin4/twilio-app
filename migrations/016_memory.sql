BEGIN;
-- Fail fast instead of queueing behind live traffic; rerun if it times out.
SET LOCAL lock_timeout = '5s';

-- The last copy of a prospect's outreach context, kept so inbound calls can
-- use it from local data. One row per workspace and phone.
CREATE TABLE IF NOT EXISTS outreach_context (
  workspace_id uuid NOT NULL,
  phone text NOT NULL,
  found boolean NOT NULL,
  ambiguous boolean NOT NULL DEFAULT false,
  payload jsonb,
  stage_fetched_at timestamptz,
  full_fetched_at timestamptz,
  PRIMARY KEY (workspace_id, phone)
);

-- What the agent knew on the call. Owners only; never shown in the app.
ALTER TABLE receptionist_calls
  ADD COLUMN IF NOT EXISTS memory_snapshot text;

-- The line an outbound AI call was placed from, so the call follows that
-- line's visibility before Twilio's call_logs row arrives (reconciliation).
ALTER TABLE receptionist_calls
  ADD COLUMN IF NOT EXISTS line_number text;

-- Whether STIR/SHAKEN fully verified an inbound AI call's caller ID. Memory
-- uses an inbound call only when it did, so a faked caller ID cannot plant
-- claims in someone's history. Null for outbound calls and older rows.
ALTER TABLE receptionist_calls
  ADD COLUMN IF NOT EXISTS caller_verified boolean;

COMMIT;
