BEGIN;
-- Fail fast instead of queueing behind live traffic; rerun if it times out.
SET LOCAL lock_timeout = '5s';

-- Outbound AI calls. Additive only: existing rows read as inbound calls.
ALTER TABLE receptionist_calls
  ADD COLUMN IF NOT EXISTS direction text NOT NULL DEFAULT 'inbound',
  ADD COLUMN IF NOT EXISTS brief text,
  ADD COLUMN IF NOT EXISTS caller_notes_snapshot text,
  ADD COLUMN IF NOT EXISTS placed_by uuid REFERENCES app_users(id),
  ADD COLUMN IF NOT EXISTS answered_by text,
  ADD COLUMN IF NOT EXISTS owner_notes jsonb;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'receptionist_calls_direction_check'
                   AND connamespace = current_schema()::regnamespace) THEN
    ALTER TABLE receptionist_calls ADD CONSTRAINT receptionist_calls_direction_check
      CHECK (direction IN ('inbound', 'outbound'));
  END IF;
END $$;

-- The 013 list plus the outcomes only an outbound call can have.
ALTER TABLE receptionist_calls
  DROP CONSTRAINT IF EXISTS receptionist_calls_outcome_check;
ALTER TABLE receptionist_calls
  ADD CONSTRAINT receptionist_calls_outcome_check
  CHECK (outcome IN ('lead', 'not_a_lead', 'spam', 'abandoned', 'failed',
    'message', 'urgent', 'support_request', 'not_support', 'prospect',
    'not_interested', 'voicemail', 'no_answer'));

-- The new profile fields also travel inside agent_profile_revisions.fields
-- (jsonb), so that table needs no change.
ALTER TABLE agent_profiles
  ADD COLUMN IF NOT EXISTS shared_instructions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS outbound_instructions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS outbound_ai_disclosure text NOT NULL DEFAULT 'in_greeting';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'agent_profiles_outbound_ai_disclosure_check'
                   AND connamespace = current_schema()::regnamespace) THEN
    ALTER TABLE agent_profiles ADD CONSTRAINT agent_profiles_outbound_ai_disclosure_check
      CHECK (outbound_ai_disclosure IN ('when_asked', 'in_greeting'));
  END IF;
END $$;

COMMIT;
