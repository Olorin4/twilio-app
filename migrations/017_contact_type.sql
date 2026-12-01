BEGIN;
-- Fail fast instead of queueing behind live traffic; rerun if it times out.
SET LOCAL lock_timeout = '5s';

-- Whether a saved contact is a driver or a broker; null when not set. The
-- dispatcher agent treats these callers differently.
ALTER TABLE phone_contacts
  ADD COLUMN IF NOT EXISTS contact_type text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'phone_contacts_contact_type_check'
      AND conrelid = 'phone_contacts'::regclass
  ) THEN
    ALTER TABLE phone_contacts
      ADD CONSTRAINT phone_contacts_contact_type_check
      CHECK (contact_type IN ('driver', 'broker'));
  END IF;
END
$$;

COMMIT;
