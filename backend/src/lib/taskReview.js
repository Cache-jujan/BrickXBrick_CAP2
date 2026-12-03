// taskReview.js: the review of a Site Manager's progress photo (Acknowledge / Flag),
// moved out of routes/tasks.js so the rules live in one place and can be tested.
//
// Rules:
//   - The owning Project Manager reviews. Acknowledge completes the task and recalculates the
//     milestone; Flag needs a reason and sends the task back to the Site Manager.
//   - Escalation: a task flagged MAX_FLAGS (3) times is escalated (tasks.reviewEscalatedAt) and
//     every active General Manager is told, with the reasons. While escalated the PM can still
//     Acknowledge but can no longer Flag (409 ESCALATED_TO_GM). The GM can Acknowledge or Flag
//     that submission. A GM decision, or a PM Acknowledge, ends the escalation.
//   - Once a task has 3 or more flags, any later PM flag escalates it again straight away: the
//     PM does not get a fresh set of three.
//
// Every function takes the transaction client, so a review and its notices commit together.

const { recalcMilestoneProgress } = require("./milestoneProgress");
const { notify, notifyGeneralManagers } = require("./notify");
const { taskReviewNotice } = require("./taskProgress");
const { assertProjectNotTerminated } = require("./projectHold");
const { isUUID } = require("./uuid");
const { LIMITS, text } = require("./inputRules");
const { recordAudit } = require("./audit");

const MAX_FLAGS = 3;
const MAX_BULK = 50;
const PM = "Project Manager";
const GM = "General Manager";

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

/** The submission with its task, milestone and project. `FOR UPDATE OF t` serialises reviews of one task. */
async function loadLog(client, logId) {
  const result = await client.query(
    `SELECT l.*, t.milestoneId, t.taskName, t.status AS taskStatus, t.reviewEscalatedAt,
            m.projectId, p.projectManagerId
       FROM task_progress_log l
       JOIN tasks t ON t.taskId = l.taskId
       JOIN milestones m ON m.milestoneId = t.milestoneId
       JOIN projects p ON p.projectId = m.projectId
      WHERE l.logId = $1
        FOR UPDATE OF t`,
    [logId]
  );
  if (result.rowCount === 0) throw fail(404, `Progress log entry ${logId} not found`);
  return result.rows[0];
}

/**
 * Review one submission. `actor` is { id, role }.
 * @returns {{ log, task, escalated: boolean }} escalated is true when THIS flag escalated the task.
 */
async function reviewSubmission(client, { logId, decision, reason, actor }, deps = {}) {
  const recalc = deps.recalcMilestoneProgress || recalcMilestoneProgress;

  if (decision !== "Acknowledge" && decision !== "Flag") throw fail(400, 'decision must be "Acknowledge" or "Flag"');
  const cleanReason = text(reason, { field: "reason", label: "Reason", max: LIMITS.reason, multiline: true });
  if (decision === "Flag" && !cleanReason) throw fail(400, "reason is required when flagging a submission");

  const log = await loadLog(client, logId);
  const escalatedBefore = Boolean(log.reviewescalatedat);

  if (actor.role === PM) {
    if (log.projectmanagerid !== actor.id) throw fail(403, "You may only review submissions on projects you manage");
    if (decision === "Flag" && escalatedBefore) {
      throw fail(409, "This task was flagged 3 times and is with the General Manager. You can still accept it.", "ESCALATED_TO_GM");
    }
  } else if (actor.role === GM) {
    if (!escalatedBefore) throw fail(403, "The General Manager reviews a submission only after its task was flagged 3 times");
  } else {
    throw fail(403, "You may not review submissions");
  }
  await assertProjectNotTerminated((sql, params) => client.query(sql, params), { projectId: log.projectid });

  // D-06: claim the row atomically. Only the request that actually flips
  // Pending Review -> something else proceeds; a concurrent one gets 0 rows and 409s.
  const claim = await client.query(
    `UPDATE task_progress_log
        SET reviewStatus = $1::varchar,
            reviewedBy = $2,
            reviewedAt = NOW(),
            reviewReason = $3
      WHERE logId = $4 AND reviewStatus = 'Pending Review'
      RETURNING *`,
    [decision === "Acknowledge" ? "Acknowledged" : "Flagged", actor.id, decision === "Flag" ? cleanReason : null, logId]
  );
  if (claim.rowCount === 0) throw fail(409, "This submission was already reviewed");
  const updatedLog = claim.rows[0];

  let task;
  let escalated = false;

  if (decision === "Acknowledge") {
    // updatedBy is the Site Manager who did the work; the reviewer is on the log row.
    const taskUpdate = await client.query(
      `UPDATE tasks
          SET completionPercentage = 100,
              status = 'Completed'::varchar,
              photoEvidenceURL = $1,
              updatedBy = $2,
              reviewEscalatedAt = NULL,
              lastUpdatedAt = NOW()
        WHERE taskId = $3
        RETURNING *`,
      [updatedLog.photoevidenceurl, updatedLog.submittedby, updatedLog.taskid]
    );
    task = taskUpdate.rows[0];
    await recalc(client, log.milestoneid);
  } else if (actor.role === GM) {
    // A GM decision ends the escalation, even a flag: the Site Manager resubmits.
    const cleared = await client.query(
      "UPDATE tasks SET reviewEscalatedAt = NULL WHERE taskId = $1 RETURNING *",
      [updatedLog.taskid]
    );
    task = cleared.rows[0];
  } else {
    const flags = await client.query(
      `SELECT reviewReason FROM task_progress_log
        WHERE taskId = $1 AND reviewStatus = 'Flagged'
        ORDER BY reviewedAt DESC`,
      [updatedLog.taskid]
    );
    if (flags.rowCount >= MAX_FLAGS) {
      const marked = await client.query(
        "UPDATE tasks SET reviewEscalatedAt = NOW() WHERE taskId = $1 RETURNING *",
        [updatedLog.taskid]
      );
      task = marked.rows[0];
      escalated = true;
      const reasons = flags.rows.slice(0, MAX_FLAGS).map((r, i) => `${i + 1}. ${r.reviewreason || "(no reason)"}`).join(" ");
      await notifyGeneralManagers(client, {
        excludeUserId: actor.id,
        type: "TaskReviewEscalated",
        entityType: "Task",
        entityId: updatedLog.taskid,
        message: `"${log.taskname}" was flagged ${flags.rowCount} times and needs your review. Reasons: ${reasons}`,
      });
    } else {
      const found = await client.query("SELECT * FROM tasks WHERE taskId = $1", [updatedLog.taskid]);
      task = found.rows[0];
    }
  }

  // Audit trail: every review decision (who, what, why), saved with the decision itself.
  await recordAudit(client, {
    actor, projectId: log.projectid,
    action: decision === "Acknowledge" ? "task_progress_acknowledged" : "task_progress_flagged",
    entityType: "Task", entityId: updatedLog.taskid,
    field: "reviewStatus", oldValue: "Pending Review", newValue: updatedLog.reviewstatus,
    reason: decision === "Flag" ? cleanReason : null,
    details: { taskName: log.taskname, logId, escalated, byGeneralManager: actor.role === GM && escalatedBefore },
  });

  // Tell the Site Manager the outcome, in the same transaction: no notice for a review that didn't happen.
  const notice = taskReviewNotice({ decision, taskName: log.taskname, reason: cleanReason });
  await notify(client, {
    recipientIds: [updatedLog.submittedby],
    excludeUserId: actor.id,
    type: notice.type,
    entityType: "Task",
    entityId: updatedLog.taskid,
    message: notice.message,
  });

  return { log: updatedLog, task, escalated };
}

/**
 * Acknowledge many submissions at once (Project Manager only, Acknowledge only, max 50).
 * One transaction per item, so one failure does not block the rest.
 * `runInTransaction(fn)` is db.withTransaction.
 * @returns {{ acknowledged: string[], skipped: { id: string, reason: string }[] }}
 */
async function bulkAcknowledge(runInTransaction, { logIds, actor }, deps = {}) {
  if (actor.role !== PM) throw fail(403, "Only a Project Manager can acknowledge in bulk");
  if (!Array.isArray(logIds) || logIds.length === 0) throw fail(400, "Select at least one submission");
  const ids = [...new Set(logIds.map(String))];
  if (ids.length > MAX_BULK) throw fail(400, `Select at most ${MAX_BULK} submissions at a time`);

  const acknowledged = [];
  const skipped = [];
  for (const id of ids) {
    if (!isUUID(id)) {
      skipped.push({ id, reason: "Not a valid submission id" });
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      await runInTransaction((client) => reviewSubmission(client, { logId: id, decision: "Acknowledge", actor }, deps));
      acknowledged.push(id);
    } catch (err) {
      if (!err.status) throw err; // a real fault, not a refusal: let the route's error handler answer
      skipped.push({ id, reason: err.message });
    }
  }
  return { acknowledged, skipped };
}

module.exports = { reviewSubmission, bulkAcknowledge, MAX_FLAGS, MAX_BULK };
