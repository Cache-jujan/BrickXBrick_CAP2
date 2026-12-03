-- 071_audit_events.sql
-- Post-defense revision C6: one append-only audit trail. Who changed what, from what to what.
--
-- Until now history existed only per area (ticket transitions, task review log, project status
-- log, voided payments). Editing a BOM overwrote the old values and left only the last editor.
-- audit_events keeps one row per changed value, written in the SAME transaction as the change
-- (lib/audit.js), so a change and its record are saved together or not at all.
--
--   actorId / actorRole   who made the change, and the role they held at that moment
--   action                what happened, e.g. bom_item_changed, bom_approved, payment_voided
--   entityType / entityId the record (BomItem, Bom, Contract, Payment, Expense, Task, User, Project)
--   projectId             the project it belongs to (NULL for account changes)
--   field / oldValue / newValue   which value changed, as text
--   reason                the reason the person gave (reopen, void, reject, flag)
--   details               extra context as JSON (item description, file name, totals)
--
-- Rows can never be edited or deleted. entityId and projectId are plain ids with no foreign key on
-- purpose, so the history stays even if the record it is about is removed later.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS audit_events (
  eventId     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurredAt  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actorId     UUID REFERENCES users(userId),
  actorRole   VARCHAR(50),
  action      VARCHAR(60) NOT NULL CHECK (btrim(action) <> ''),
  entityType  VARCHAR(40) NOT NULL CHECK (btrim(entityType) <> ''),
  entityId    UUID NULL,
  projectId   UUID NULL,
  field       VARCHAR(60) NULL,
  oldValue    TEXT NULL,
  newValue    TEXT NULL,
  reason      TEXT NULL,
  details     JSONB NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_project ON audit_events (projectId, occurredAt DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_entity ON audit_events (entityType, entityId);
CREATE INDEX IF NOT EXISTS idx_audit_events_time ON audit_events (occurredAt DESC);

-- Append-only: an UPDATE or DELETE of any row, or a TRUNCATE, is refused. (Unlike the tamper
-- alert guard there is no switch to turn this off: nobody edits an audit trail, test data included.)
CREATE OR REPLACE FUNCTION audit_events_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The audit trail is append-only: audit events cannot be changed or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_events_guard ON audit_events;
CREATE TRIGGER trg_audit_events_guard
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_guard();

DROP TRIGGER IF EXISTS trg_audit_events_no_truncate ON audit_events;
CREATE TRIGGER trg_audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_guard();
