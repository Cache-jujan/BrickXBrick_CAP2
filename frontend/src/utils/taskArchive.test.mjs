import test from "node:test";
import assert from "node:assert/strict";
import { splitTasks } from "./taskArchive.js";

const NOW = new Date("2026-12-10T12:00:00Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000).toISOString();
const done = (id, completedat, extra = {}) => ({ taskid: id, status: "Completed", completedat, ...extra });

test("open tasks come first, nearest due date first", () => {
  const { open } = splitTasks([
    { taskid: "b", status: "Pending", duedate: "2026-12-20" },
    { taskid: "a", status: "Pending", duedate: "2026-12-12" },
    { taskid: "c", status: "Pending" },
  ], NOW);
  assert.deepEqual(open.map((t) => t.taskid), ["a", "b", "c"]);
});

test("completed within 7 days is recent, older is archived", () => {
  const { recent, archived } = splitTasks([done("new", daysAgo(2)), done("edge", daysAgo(7)), done("old", daysAgo(8))], NOW);
  assert.deepEqual(recent.map((t) => t.taskid), ["new", "edge"]);
  assert.deepEqual(archived.map((t) => t.taskid), ["old"]);
});

test("falls back to lastupdatedat when completedat is missing", () => {
  const { archived } = splitTasks([{ taskid: "x", status: "Completed", lastupdatedat: daysAgo(30) }], NOW);
  assert.equal(archived.length, 1);
});

test("a completed task with no date stays recent", () => {
  const { recent } = splitTasks([{ taskid: "x", status: "Completed" }], NOW);
  assert.equal(recent.length, 1);
});

test("newest completion first, and nothing is lost", () => {
  const tasks = [done("a", daysAgo(20)), done("b", daysAgo(10)), done("c", daysAgo(1)), { taskid: "d", status: "Pending" }];
  const { open, recent, archived } = splitTasks(tasks, NOW);
  assert.deepEqual(archived.map((t) => t.taskid), ["b", "a"]);
  assert.equal(open.length + recent.length + archived.length, tasks.length);
});

test("a missing or non-array list gives empty groups", () => {
  assert.deepEqual(splitTasks(undefined, NOW), { open: [], recent: [], archived: [] });
});
