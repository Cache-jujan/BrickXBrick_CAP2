-- 073_payment_proof.sql
-- A client payment can carry its proof: a photo or PDF of the deposit slip, bank transfer
-- or official receipt. Optional, and added once.
--
--   proofUrl  where the file is stored (the private R2 bucket, key payment-proofs/<uuid>.<ext>).
--             Like every stored file URL, it is turned into a one-hour signed link on the way
--             out of the API (middleware/r2Urls.js), so the file is never publicly readable.
--
-- A payment is never edited or deleted (063), so a proof is added once and kept: a wrong
-- upload is fixed by voiding the payment and recording it again. The proof stays with a
-- voided payment so the record is complete.
--
-- Safe to re-run.

ALTER TABLE clientPayments ADD COLUMN IF NOT EXISTS proofUrl VARCHAR(500) NULL;
