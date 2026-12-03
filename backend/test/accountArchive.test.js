// C7: which accounts are archived, and the safety rules around it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { isInactive, inactiveCutoff, parseInactiveDays, runAccountArchive } = require("../src/lib/accountArchive");

const NOW = new Date("2026-12-03T00:00:00Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86400000);

test("the inactive-days setting is kept between 30 and 730, with 90 as the fallback", () => {
  assert.equal(parseInactiveDays("90"), 90);
  assert.equal(parseInactiveDays("5"), 30);
  assert.equal(parseInactiveDays("5000"), 730);
  assert.equal(parseInactiveDays("abc"), 90);
  assert.equal(parseInactiveDays(undefined), 90);
  assert.equal(parseInactiveDays("45.5"), 90);
});

test("only an active, non-admin account idle past the cutoff is inactive", () => {
  const base = { status: "Active", role: "Purchaser", lastseenat: daysAgo(91) };
  assert.equal(isInactive(base, NOW, 90), true);
  assert.equal(isInactive({ ...base, lastseenat: daysAgo(89) }, NOW, 90), false);
  assert.equal(isInactive({ ...base, role: "System Administrator" }, NOW, 90), false);
  assert.equal(isInactive({ ...base, status: "Inactive" }, NOW, 90), false);
  assert.equal(isInactive({ ...base, lastseenat: null }, NOW, 90), false); // no dates at all: kept
  assert.equal(inactiveCutoff(NOW, 90).toISOString(), daysAgo(90).toISOString());
});

// A tiny fake database: users plus the statements the job runs.
function fakeDb({ users, openWorkIds = [], lockFree = true, days = "90" }) {
  const log = { updates: [], audits: [], notices: [] };
  const run = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, " ").trim();
    if (q.startsWith("SELECT settingValue")) return { rows: [{ settingvalue: days }] };
    if (q.startsWith("SELECT pg_try_advisory_xact_lock")) return { rows: [{ got: lockFree }] };
    if (q.startsWith("SAVEPOINT") || q.startsWith("RELEASE") || q.startsWith("ROLLBACK")) return { rows: [] };
    if (q.includes("FROM users WHERE status = 'Active'") && q.includes("lastSeenAt < $2")) {
      return { rows: users.filter((u) => u.status === "Active" && u.role !== "System Administrator" && ((u.lastseenat && u.lastseenat < params[1]) || (!u.lastseenat && u.createdat && u.createdat < params[2]))) };
    }
    if (q.includes("FROM users WHERE userID = $1 FOR UPDATE")) return { rows: users.filter((u) => u.userid === params[0]) };
    if (q.includes("FROM projects")) return { rows: openWorkIds.includes(params[0]) ? [{ name: "Casa", asrole: "Project Manager" }] : [] };
    if (q.includes("FROM tasks") || q.includes("FROM tickets") || q.includes("FROM materialrequests")) return { rows: [{ n: 0 }] };
    if (q.startsWith("UPDATE users SET status = 'Inactive'")) { log.updates.push(params); return { rows: [] }; }
    if (q.startsWith("INSERT INTO audit_events")) { log.audits.push(params); return { rows: [{ eventid: "e" }] }; }
    if (q.includes("role = 'System Administrator' AND status = 'Active'")) return { rows: [{ userid: "admin-1" }] };
    if (q.startsWith("INSERT INTO notifications")) { log.notices.push(params); return { rows: [] }; }
    throw new Error(`unexpected query: ${q.slice(0, 90)}`);
  };
  return { log, deps: { query: run, withTransaction: (fn) => fn({ query: run }), now: NOW } };
}

const U = (id, role, ageDays, status = "Active", createdDaysAgo = 400) => ({
  userid: id, name: id, role, status, lastseenat: ageDays === null ? null : daysAgo(ageDays), createdat: daysAgo(createdDaysAgo),
});

test("archives an idle account, writes the audit row and tells the System Administrator", async () => {
  const { log, deps } = fakeDb({ users: [U("u1", "Purchaser", 120)] });
  const out = await runAccountArchive(deps);
  assert.deepEqual(out.archived.map((a) => a.userId), ["u1"]);
  assert.equal(log.updates.length, 1);
  assert.match(log.updates[0][2], /No activity for 90 days/);
  assert.equal(log.audits.length, 1);
  assert.equal(log.audits[0][1], "System"); // actorRole
  assert.equal(log.notices.length, 1);
  assert.equal(log.notices[0][0], "admin-1");
});

test("keeps someone who still has open work, and never touches a System Administrator", async () => {
  const { log, deps } = fakeDb({ users: [U("pm", "Project Manager", 200), U("sa", "System Administrator", 400), U("p", "Purchaser", 100)], openWorkIds: ["pm"] });
  const out = await runAccountArchive(deps);
  assert.deepEqual(out.archived.map((a) => a.userId), ["p"]);
  assert.equal(out.skippedOpenWork, 1);
  assert.equal(log.updates.length, 1);
});

test("does nothing when another server holds the lock, or when everyone is recent", async () => {
  const locked = fakeDb({ users: [U("u1", "Purchaser", 500)], lockFree: false });
  const a = await runAccountArchive(locked.deps);
  assert.equal(a.skipped, true);
  assert.equal(locked.log.updates.length, 0);
  const recent = fakeDb({ users: [U("u1", "Purchaser", 10)] });
  assert.equal((await runAccountArchive(recent.deps)).archived.length, 0);
});

test("a changed setting changes the cutoff", async () => {
  const { deps } = fakeDb({ users: [U("u1", "Purchaser", 50)], days: "30" });
  assert.equal((await runAccountArchive(deps)).archived.length, 1);
});

test("an account that never signed in is archived 14 days after it was created (a wrong email cannot hold a role place)", async () => {
  const { log, deps } = fakeDb({ users: [U("typo", "Purchaser", null, "Active", 15), U("new", "Purchaser", null, "Active", 5), U("sa", "System Administrator", null, "Active", 60)] });
  const out = await runAccountArchive(deps);
  assert.deepEqual(out.archived.map((a) => a.userId), ["typo"]);
  assert.match(log.updates[0][2], /Never signed in within 14 days/);
  assert.equal(log.audits.length, 1);
  assert.match(log.notices[0][5] ?? log.notices[0].join(" "), /never signed in/);
  assert.equal(isInactive({ status: "Active", role: "Purchaser", lastseenat: null, createdat: daysAgo(13) }, NOW, 90), false);
  assert.equal(isInactive({ status: "Active", role: "Purchaser", lastseenat: null, createdat: daysAgo(15) }, NOW, 90), true);
});
