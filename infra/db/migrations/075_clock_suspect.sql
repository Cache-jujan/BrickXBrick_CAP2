-- 075_clock_suspect.sql
-- N1: phone-clock tampering. The phone stamps offline work with ITS clock
-- (capturedAt). It now also sends lastServerSeenAt, the newest server time it
-- ever heard. A capturedAt earlier than that (minus 2 minutes of slack) means
-- the clock was turned back: clockSuspect = TRUE (backend/src/lib/clockCheck.js).
--
-- The server's own arrival time is the truth and already exists:
--   daily_progress_checkins.submittedAt  DEFAULT NOW()  (migration 048)
--   task_progress_log.createdAt          DEFAULT NOW()  (migration 013)
-- so no receivedAt column is added.
--
--   daily_progress_checkins  lastServerSeenAt, clockSuspect. A suspect check-in is
--                            never on time (CHECK, NOT VALID: old rows are not checked).
--   task_progress_log        capturedAt, lastServerSeenAt, clockSuspect
--   FraudFlags               new flag type Clock_Suspect (expenses); every earlier
--                            type is kept.
--
-- Safe to re-run.

ALTER TABLE daily_progress_checkins ADD COLUMN IF NOT EXISTS lastServerSeenAt TIMESTAMP NULL;
ALTER TABLE daily_progress_checkins ADD COLUMN IF NOT EXISTS clockSuspect BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE task_progress_log ADD COLUMN IF NOT EXISTS capturedAt TIMESTAMP NULL;
ALTER TABLE task_progress_log ADD COLUMN IF NOT EXISTS lastServerSeenAt TIMESTAMP NULL;
ALTER TABLE task_progress_log ADD COLUMN IF NOT EXISTS clockSuspect BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'daily_checkins_clock_suspect_not_on_time'
       AND conrelid = 'daily_progress_checkins'::regclass
  ) THEN
    ALTER TABLE daily_progress_checkins
      ADD CONSTRAINT daily_checkins_clock_suspect_not_on_time
      CHECK (clockSuspect = FALSE OR onTime = FALSE) NOT VALID;
  END IF;
END $$;

ALTER TABLE FraudFlags DROP CONSTRAINT IF EXISTS fraudflags_flagtype_check;
ALTER TABLE FraudFlags ADD CONSTRAINT fraudflags_flagtype_check
  CHECK (flagType IN ('BIR_Duplicate', 'Vendor_Validation', 'Ticket_Mismatch', 'Receipt_Adjustment',
                      'Receipt_Edited', 'Manual_Entry', 'Screening_Failed', 'Clock_Suspect'));
