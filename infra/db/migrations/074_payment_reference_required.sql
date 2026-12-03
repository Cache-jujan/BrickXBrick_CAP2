-- 074_payment_reference_required.sql
-- The reference (OR number or bank transfer reference) is now required when a client
-- payment is recorded, so every payment can be traced to a receipt or a bank record
-- (063 made it optional).
--
-- It is enforced by a trigger on INSERT only, not by a CHECK constraint: a CHECK, even a
-- NOT VALID one, is tested again whenever a row is updated, which would block voiding an
-- older payment that has no reference, or attaching a proof to it (073). Payments recorded
-- before this migration stay exactly as they are; every payment recorded from now on must
-- carry a reference.
-- Safe to re-run.

CREATE OR REPLACE FUNCTION clientpayments_require_reference() RETURNS trigger AS $$
BEGIN
  IF NEW.referenceNo IS NULL OR btrim(NEW.referenceNo) = '' THEN
    RAISE EXCEPTION 'A client payment needs its reference (OR or bank reference)'
      USING ERRCODE = '23514', CONSTRAINT = 'clientpayments_reference_required';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS clientpayments_reference_required ON clientPayments;
CREATE TRIGGER clientpayments_reference_required
  BEFORE INSERT ON clientPayments
  FOR EACH ROW EXECUTE FUNCTION clientpayments_require_reference();
