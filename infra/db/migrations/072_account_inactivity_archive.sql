-- 072: auto-archive inactive accounts (post-defense revision C7).
--
-- An account nobody has used for a long time is archived automatically: it becomes
-- status 'Inactive' (so every "active accounts only" list, picker and role limit
-- already ignores it) and is stamped with archivedAt / archiveReason so the System
-- Administrator can tell it from an account they deactivated themselves.
--
--   users.lastSeenAt     last time the person used the system (set by requireAuth)
--   users.archivedAt     when the system archived the account (NULL = never auto-archived)
--   users.archiveReason  why, in plain words
--   system_settings.account_inactive_days   days without use before archiving (default 90)
--
-- Safe to run again: columns and the setting use IF NOT EXISTS / ON CONFLICT, and the
-- backfill only touches accounts that have no lastSeenAt yet.

ALTER TABLE users ADD COLUMN IF NOT EXISTS lastSeenAt TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS archivedAt TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS archiveReason TEXT NULL;

-- Everyone who is active today starts the clock now, so nobody is archived on the first run
-- just because the system never recorded their last visit before.
UPDATE users SET lastSeenAt = NOW() WHERE lastSeenAt IS NULL AND status = 'Active';

INSERT INTO system_settings (settingKey, settingValue, description)
VALUES ('account_inactive_days', '90',
        'Days an account can go unused before the system archives it (30 to 730). System Administrators are never archived.')
ON CONFLICT (settingKey) DO NOTHING;

-- The System Administrator is told when the system archives someone.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'ScheduleVarianceAlert', 'ExpenseRejected', 'TamperAlert', 'TaskAssigned',
    'ProjectAssigned', 'ProjectActivated', 'BOMApproved', 'BOMReopened',
    'TicketSubmitted', 'TicketAcknowledged', 'TicketResolved', 'TicketRejected',
    'TaskAcknowledged', 'TaskFlagged',
    'CheckinIssue', 'CheckinFlagged',
    'BlockchainOverdue', 'ExpenseApproved',
    'ReceiptScanReady', 'ReceiptScanFailed',
    'ProjectSuspended', 'ProjectResumed',
    'ProjectTerminated',
    'ExpenseResubmitted', 'TaskSubmitted',
    'ProjectCompleted', 'ProjectUnassigned',
    'TaskReviewEscalated',
    'AccountArchived'
  ));

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_relatedentitytype_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_relatedentitytype_check
  CHECK (relatedEntityType IN ('Milestone', 'Task', 'Expense', 'Project', 'Ticket', 'Checkin', 'ReceiptScan', 'User'));
