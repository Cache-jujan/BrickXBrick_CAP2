-- 069_bom_agreement_ref_required.sql
-- Post-defense revision C1: the agreement or contract reference number is now
-- required when the General Manager approves a BOM, so every approval can be
-- traced to a signed paper document (037 made it optional).
--
-- The CHECK is NOT VALID: BOMs approved before this migration stay as they are
-- and are not re-checked; every BOM approved or updated from now on must carry
-- a reference. Reopening a BOM clears the agreement and sets status back to
-- Draft, so a reopen is never blocked by this rule.
-- Safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'boms_approved_needs_reference') THEN
    ALTER TABLE boms
      ADD CONSTRAINT boms_approved_needs_reference
      CHECK (status <> 'Approved' OR agreementRef IS NOT NULL)
      NOT VALID;
  END IF;
END $$;
