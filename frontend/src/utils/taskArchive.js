// taskArchive.js: split a milestone's tasks into open, recently completed and archived.
// Same 7-day rule as the Site Manager's phone (mobile/lib/sm-dashboard.js splitTasks).
// Display only: nothing is moved or deleted, so progress and reports are unaffected.

export const ARCHIVE_AFTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A calendar day (local midnight) as a Date, or null when unreadable. */
export function toDay(value) {
  if (!value) return null;
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  const d = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function completedOn(task) {
  return task.completedat || task.lastupdatedat || null;
}

/**
 * open:     not completed, nearest due date first
 * recent:   completed in the last 7 days, newest first
 * archived: completed more than 7 days ago, newest first
 */
export function splitTasks(tasks, now = new Date()) {
  const list = Array.isArray(tasks) ? tasks : [];
  const byDue = (a, b) => (toDay(a.duedate)?.getTime() ?? Infinity) - (toDay(b.duedate)?.getTime() ?? Infinity);
  const byDone = (a, b) => (Date.parse(completedOn(b)) || 0) - (Date.parse(completedOn(a)) || 0);
  const open = list.filter((t) => t.status !== "Completed").sort(byDue);
  const recent = [];
  const archived = [];
  for (const t of list.filter((x) => x.status === "Completed")) {
    const done = Date.parse(completedOn(t));
    const old = Number.isFinite(done) && now.getTime() - done > ARCHIVE_AFTER_DAYS * DAY_MS;
    (old ? archived : recent).push(t);
  }
  return { open, recent: recent.sort(byDone), archived: archived.sort(byDone) };
}
