// taskReview.js: escalation after 3 flags, GM review, bulk acknowledge.
// No database: a fake client answers the handful of queries the review makes.
const test = require("node:test");
const assert = require("node:assert/strict");
const { reviewSubmission, bulkAcknowledge, MAX_FLAGS } = require("../src/lib/taskReview");

const PM = { id: "pm-1", role: "Project Manager" };
const OTHER_PM = { id: "pm-2", role: "Project Manager" };
const GM = { id: "gm-1", role: "General Manager" };
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

// One task with a list of submissions. `flagsSoFar` earlier submissions are already Flagged.
function makeWorld({ flagsSoFar = 0, escalated = false, projectStatus = "Active", pendingIds = [uuid(1)] } = {}) {
  const world = {
    task: { taskid: "task-1", reviewescalatedat: escalated ? new Date() : null, status: "Pending" },
    logs: [],
    notifications: [],
    audit: [],
    recalcs: 0,
  };
  for (let i = 0; i < flagsSoFar; i += 1) {
    world.logs.push({ logid: `old-${i}`, taskid: "task-1", reviewstatus: "Flagged", reviewreason: `reason ${i + 1}`, reviewedat: new Date(2026, 0, i + 1) });
  }
  for (const id of pendingIds) {
    world.logs.push({ logid: id, taskid: "task-1", submittedby: "sm-1", photoevidenceurl: "p.jpg", reviewstatus: "Pending Review" });
  }
  world.client = {
    async query(sql, params = []) {
      const q = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
      if (q.startsWith("select l.*, t.milestoneid")) {
        const log = world.logs.find((l) => l.logid === params[0]);
        if (!log) return { rowCount: 0, rows: [] };
        return {
          rowCount: 1,
          rows: [{ ...log, milestoneid: "ms-1", taskname: "Pour slab", projectid: "proj-1", projectmanagerid: PM.id, reviewescalatedat: world.task.reviewescalatedat }],
        };
      }
      if (q.startsWith("select p.status from projects")) return { rowCount: 1, rows: [{ status: projectStatus }] };
      if (q.startsWith("update task_progress_log")) {
        const [status, by, reason, logId] = params;
        const log = world.logs.find((l) => l.logid === logId && l.reviewstatus === "Pending Review");
        if (!log) return { rowCount: 0, rows: [] };
        Object.assign(log, { reviewstatus: status, reviewedby: by, reviewreason: reason, reviewedat: new Date() });
        return { rowCount: 1, rows: [{ ...log }] };
      }
      if (q.startsWith("update tasks set completionpercentage")) {
        Object.assign(world.task, { status: "Completed", reviewescalatedat: null });
        return { rowCount: 1, rows: [{ ...world.task }] };
      }
      if (q.startsWith("select reviewreason from task_progress_log")) {
        const flagged = world.logs.filter((l) => l.reviewstatus === "Flagged").sort((a, b) => b.reviewedat - a.reviewedat);
        return { rowCount: flagged.length, rows: flagged.map((l) => ({ reviewreason: l.reviewreason })) };
      }
      if (q.startsWith("update tasks set reviewescalatedat = now()")) {
        world.task.reviewescalatedat = new Date();
        return { rowCount: 1, rows: [{ ...world.task }] };
      }
      if (q.startsWith("update tasks set reviewescalatedat = null")) {
        world.task.reviewescalatedat = null;
        return { rowCount: 1, rows: [{ ...world.task }] };
      }
      if (q.startsWith("select * from tasks")) return { rowCount: 1, rows: [{ ...world.task }] };
      if (q.startsWith("select userid from users where role = 'general manager'")) {
        return { rowCount: 2, rows: [{ userid: GM.id }, { userid: "gm-2" }] };
      }
      if (q.startsWith("insert into audit_events")) {
        const [actorId, actorRole, action, entityType, entityId, projectId, field, oldValue, newValue, reason, details] = params;
        world.audit.push({ actorId, actorRole, action, entityType, entityId, projectId, field, oldValue, newValue, reason, details: details && JSON.parse(details) });
        return { rowCount: 1, rows: [{ eventid: "evt" }] };
      }
      if (q.startsWith("insert into notifications")) {
        const [recipient, type, , , message] = params;
        world.notifications.push({ recipient, type, message });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`unexpected query: ${q}`);
    },
  };
  world.deps = { recalcMilestoneProgress: async () => { world.recalcs += 1; } };
  return world;
}

const review = (world, args) => reviewSubmission(world.client, args, world.deps);
const flag = (world, logId, actor = PM, reason = "Photo is blurry") => review(world, { logId, decision: "Flag", reason, actor });

test("the 1st and 2nd flag do not escalate", async () => {
  for (const before of [0, 1]) {
    const world = makeWorld({ flagsSoFar: before });
    const out = await flag(world, uuid(1));
    assert.equal(out.escalated, false);
    assert.equal(world.task.reviewescalatedat, null);
    assert.deepEqual(world.notifications.map((n) => n.type), ["TaskFlagged"]);
  }
});

test("the 3rd flag escalates the task and tells every active GM the reasons", async () => {
  const world = makeWorld({ flagsSoFar: MAX_FLAGS - 1 });
  const out = await flag(world, uuid(1), PM, "Still blurry");
  assert.equal(out.escalated, true);
  assert.ok(world.task.reviewescalatedat);
  const gmNotices = world.notifications.filter((n) => n.type === "TaskReviewEscalated");
  assert.deepEqual(gmNotices.map((n) => n.recipient).sort(), ["gm-1", "gm-2"]);
  for (const reason of ["Still blurry", "reason 1", "reason 2"]) assert.match(gmNotices[0].message, new RegExp(reason));
  assert.ok(world.notifications.some((n) => n.type === "TaskFlagged" && n.recipient === "sm-1"));
});

test("a 4th PM flag is refused while the task is escalated, but the PM can still acknowledge", async () => {
  const world = makeWorld({ flagsSoFar: 3, escalated: true });
  await assert.rejects(() => flag(world, uuid(1)), (err) => err.status === 409 && err.code === "ESCALATED_TO_GM");
  assert.equal(world.logs.find((l) => l.logid === uuid(1)).reviewstatus, "Pending Review");

  const out = await review(world, { logId: uuid(1), decision: "Acknowledge", actor: PM });
  assert.equal(out.task.status, "Completed");
  assert.equal(world.task.reviewescalatedat, null);
  assert.equal(world.recalcs, 1);
});

test("a GM decision clears the escalation, and a later PM flag escalates again", async () => {
  const world = makeWorld({ flagsSoFar: 3, escalated: true, pendingIds: [uuid(1), uuid(2)] });
  await flag(world, uuid(1), GM, "GM: retake from the left");
  assert.equal(world.task.reviewescalatedat, null);

  // The PM is not given a fresh set of three: the next PM flag goes straight back to the GM.
  const out = await flag(world, uuid(2), PM, "Again");
  assert.equal(out.escalated, true);
  assert.ok(world.task.reviewescalatedat);
});

test("a GM acknowledge clears the escalation and completes the task", async () => {
  const world = makeWorld({ flagsSoFar: 3, escalated: true });
  const out = await review(world, { logId: uuid(1), decision: "Acknowledge", actor: GM });
  assert.equal(out.task.status, "Completed");
  assert.equal(world.task.reviewescalatedat, null);
});

test("a GM cannot review a task that is not escalated", async () => {
  const world = makeWorld({ flagsSoFar: 1 });
  await assert.rejects(() => review(world, { logId: uuid(1), decision: "Acknowledge", actor: GM }), (err) => err.status === 403);
});

test("another PM cannot review, and a flag needs a reason", async () => {
  const world = makeWorld();
  await assert.rejects(() => flag(world, uuid(1), OTHER_PM), (err) => err.status === 403);
  await assert.rejects(() => review(world, { logId: uuid(1), decision: "Flag", reason: "  ", actor: PM }), (err) => err.status === 400);
  await assert.rejects(() => review(world, { logId: uuid(1), decision: "Maybe", actor: PM }), (err) => err.status === 400);
});

test("a submission that was already reviewed is a 409", async () => {
  const world = makeWorld();
  await review(world, { logId: uuid(1), decision: "Acknowledge", actor: PM });
  await assert.rejects(() => review(world, { logId: uuid(1), decision: "Acknowledge", actor: PM }), (err) => err.status === 409);
});

test("a terminated project is read-only", async () => {
  const world = makeWorld({ projectStatus: "Cancelled" });
  await assert.rejects(() => review(world, { logId: uuid(1), decision: "Acknowledge", actor: PM }), (err) => err.code === "PROJECT_TERMINATED");
});

// ---- bulk ----

// withTransaction stand-in: runs fn against the world's client.
const runIn = (world) => (fn) => fn(world.client);

test("bulk acknowledges every pending item and recalculates", async () => {
  const ids = [uuid(1), uuid(2), uuid(3)];
  const world = makeWorld({ pendingIds: ids });
  const out = await bulkAcknowledge(runIn(world), { logIds: ids, actor: PM }, world.deps);
  assert.deepEqual(out.acknowledged, ids);
  assert.deepEqual(out.skipped, []);
  assert.equal(world.recalcs, 3);
});

test("bulk skips items that are not pending, unknown or not a valid id, and carries on", async () => {
  const world = makeWorld({ pendingIds: [uuid(1), uuid(2)] });
  await review(world, { logId: uuid(2), decision: "Acknowledge", actor: PM }); // already reviewed
  const out = await bulkAcknowledge(runIn(world), { logIds: [uuid(1), uuid(2), uuid(9), "nope", uuid(1)], actor: PM }, world.deps);
  assert.deepEqual(out.acknowledged, [uuid(1)]);
  assert.deepEqual(out.skipped.map((s) => s.id), [uuid(2), uuid(9), "nope"]);
  assert.match(out.skipped[0].reason, /already reviewed/);
});

test("bulk cannot acknowledge another PM's project", async () => {
  const world = makeWorld();
  const out = await bulkAcknowledge(runIn(world), { logIds: [uuid(1)], actor: OTHER_PM }, world.deps);
  assert.deepEqual(out.acknowledged, []);
  assert.match(out.skipped[0].reason, /projects you manage/);
  assert.equal(world.logs.find((l) => l.logid === uuid(1)).reviewstatus, "Pending Review");
});

test("bulk needs a PM, 1 to 50 ids", async () => {
  const world = makeWorld();
  await assert.rejects(() => bulkAcknowledge(runIn(world), { logIds: [uuid(1)], actor: GM }, world.deps), (err) => err.status === 403);
  await assert.rejects(() => bulkAcknowledge(runIn(world), { logIds: [], actor: PM }, world.deps), (err) => err.status === 400);
  await assert.rejects(() => bulkAcknowledge(runIn(world), { logIds: undefined, actor: PM }, world.deps), (err) => err.status === 400);
  const tooMany = Array.from({ length: 51 }, (_, i) => uuid(i + 100));
  await assert.rejects(() => bulkAcknowledge(runIn(world), { logIds: tooMany, actor: PM }, world.deps), (err) => err.status === 400);
});


// C6: every review decision leaves an audit row, written with the decision

test("an acknowledge and a flag each write an audit row with who, what and why", async () => {
  const world = makeWorld({ pendingIds: [uuid(1), uuid(2)] });
  await review(world, { logId: uuid(1), decision: "Acknowledge", actor: PM });
  await flag(world, uuid(2), PM, "Photo is blurry");
  assert.deepEqual(
    world.audit.map((a) => [a.action, a.field, a.oldValue, a.newValue, a.reason]),
    [
      ["task_progress_acknowledged", "reviewStatus", "Pending Review", "Acknowledged", null],
      ["task_progress_flagged", "reviewStatus", "Pending Review", "Flagged", "Photo is blurry"],
    ]
  );
  assert.equal(world.audit[0].entityType, "Task");
  assert.equal(world.audit[1].actorRole, "Project Manager");
  assert.equal(world.audit[1].details.taskName, "Pour slab");
  assert.equal(world.audit[1].projectId, null, "fixture ids are not UUIDs, so they are dropped, never stored half-valid");
});

test("the 3rd flag's audit row says the task was escalated, and a refused review writes none", async () => {
  const world = makeWorld({ flagsSoFar: MAX_FLAGS - 1 });
  await flag(world, uuid(1));
  assert.equal(world.audit.at(-1).details.escalated, true);

  const blocked = makeWorld({ flagsSoFar: 3, escalated: true });
  await assert.rejects(() => flag(blocked, uuid(1)));
  assert.equal(blocked.audit.length, 0);
});
