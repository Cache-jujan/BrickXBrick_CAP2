-- 068_task_review_escalation.sql
--
-- Stops a Project Manager from flagging the same task forever.
--
--   tasks.reviewEscalatedAt   set when a task's 3rd Flag lands. While set, the PM can still
--                             Acknowledge but can no longer Flag, and the General Manager can
--                             review that task's submission. A GM decision (or a PM
--                             Acknowledge) clears it.
--   TaskReviewEscalated       new notification type: every active General Manager is told
--                             when a task is escalated.
--
-- The notification list repeats every value allowed today (067), then adds the new one.
-- Existing rows are untouched. Safe to run twice.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS reviewEscalatedAt TIMESTAMPTZ NULL;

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
    'TaskReviewEscalated'
  ));
