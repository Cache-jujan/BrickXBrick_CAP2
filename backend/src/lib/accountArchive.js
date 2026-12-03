// accountArchive.js (C7): archive accounts nobody has used for a long time.
//
// An archived account becomes status 'Inactive' with archivedAt / archiveReason stamped, so every
// "active accounts only" list and picker already ignores it, and its role place is freed. It is
// not deleted: a System Administrator can reactivate it (which restarts its clock).
//
// An account that never signed in (a wrong email, an invitation nobody opened) is archived much
// sooner, NEVER_SIGNED_IN_DAYS after it was created, so a typo cannot hold a role place for months.
// Invitation links expire within days, so waiting 90 days would only hide the problem.
//
// Never archived:
//   - a System Administrator (the last one could lock everyone out)
//   - anyone who still has open work (open project, unfinished tasks, waiting requests):
//     archiving them would leave that work stuck, the same rule as a manual deactivation
//
// runAccountArchive() is safe to call from several servers at once: it takes a Postgres advisory
// lock for the whole pass, and re-checks every person inside their own transaction.

const db = require("./db");
const { findOpenWork, hasOpenWork } = require("./userOpenWork");
const { recordAudit } = require("./audit");
const { notify } = require("./notify");

const SETTING_KEY = "account_inactive_days";
const DEFAULT_DAYS = 90;
const MIN_DAYS = 30;
const MAX_DAYS = 730;
const ADVISORY_LOCK_KEY = 7_207_201; // any fixed number; only this job uses it
const NEVER_SIGNED_IN_DAYS = 14;
const NEVER_ARCHIVED_ROLES = ["System Administrator"];
const DAY_MS = 24 * 60 * 60 * 1000;

/** The number of days from the setting, kept inside 30 to 730; anything unusable gives the default. */
function parseInactiveDays(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(MIN_DAYS, n));
}

/** The moment before which "last seen" counts as inactive. */
function inactiveCutoff(now, days) {
  return new Date(new Date(now).getTime() - days * DAY_MS);
}

/**
 * True when this account should be archived by the clock alone (open work is checked separately).
 * Someone who signed in before is idle after `days`; someone who never signed in is idle
 * NEVER_SIGNED_IN_DAYS after the account was created. No date at all means nothing says how
 * long it has been idle, so it is kept.
 */
function isInactive(user, now, days) {
  if (!user || user.status !== "Active") return false;
  if (NEVER_ARCHIVED_ROLES.includes(user.role)) return false;
  if (user.lastseenat) return new Date(user.lastseenat).getTime() < inactiveCutoff(now, days).getTime();
  if (!user.createdat) return false;
  return new Date(user.createdat).getTime() < inactiveCutoff(now, NEVER_SIGNED_IN_DAYS).getTime();
}

async function readInactiveDays(runQuery) {
  const r = await runQuery("SELECT settingValue FROM system_settings WHERE settingKey = $1", [SETTING_KEY]);
  return parseInactiveDays(r.rows[0]?.settingvalue);
}

/**
 * One pass. deps = { query, withTransaction, now } for tests.
 * Returns { days, archived: [{ userId, name, role }], skippedOpenWork: n, skipped: boolean }.
 */
async function runAccountArchive(deps = {}) {
  const query = deps.query || db.query;
  const withTransaction = deps.withTransaction || db.withTransaction;
  const now = deps.now ? new Date(deps.now) : new Date();

  const days = await readInactiveDays(query);
  const cutoff = inactiveCutoff(now, days);
  const neverSignedInCutoff = inactiveCutoff(now, NEVER_SIGNED_IN_DAYS);
  const result = { days, archived: [], skippedOpenWork: 0, skipped: false };

  // Another server is already doing this pass: do nothing. The lock lives on one connection, so
  // the whole pass runs inside one transaction-level lock holder.
  return withTransaction(async (lockClient) => {
    const lock = await lockClient.query("SELECT pg_try_advisory_xact_lock($1) AS got", [ADVISORY_LOCK_KEY]);
    if (!lock.rows[0].got) return { ...result, skipped: true };

    const candidates = await lockClient.query(
      `SELECT userID, name, role, lastSeenAt, createdAt
         FROM users
        WHERE status = 'Active'
          AND role <> ALL($1::text[])
          AND (lastSeenAt < $2 OR (lastSeenAt IS NULL AND createdAt < $3))
        ORDER BY COALESCE(lastSeenAt, createdAt)`,
      [NEVER_ARCHIVED_ROLES, cutoff, neverSignedInCutoff]
    );

    for (const c of candidates.rows) {
      // A savepoint per person: one failure never blocks the others.
      await lockClient.query("SAVEPOINT archive_one");
      try {
        // Re-read under a row lock: they may have signed in or been deactivated since the list was read.
        const fresh = await lockClient.query(
          "SELECT userID, name, role, status, lastSeenAt, createdAt FROM users WHERE userID = $1 FOR UPDATE",
          [c.userid]
        );
        const user = fresh.rows[0];
        if (!isInactive(user, now, days)) {
          await lockClient.query("RELEASE SAVEPOINT archive_one");
          continue;
        }
        if (hasOpenWork(await findOpenWork((sql, params) => lockClient.query(sql, params), user.userid))) {
          result.skippedOpenWork += 1;
          await lockClient.query("RELEASE SAVEPOINT archive_one");
          continue;
        }
        const neverSignedIn = !user.lastseenat;
        const idleDays = neverSignedIn ? NEVER_SIGNED_IN_DAYS : days;
        const reason = neverSignedIn ? `Never signed in within ${idleDays} days of being created` : `No activity for ${idleDays} days`;
        await lockClient.query(
          `UPDATE users SET status = 'Inactive', archivedAt = $2, archiveReason = $3 WHERE userID = $1`,
          [user.userid, now, reason]
        );
        await recordAudit(lockClient, {
          actorId: null,
          actorRole: "System",
          action: "user_status_changed",
          entityType: "User",
          entityId: user.userid,
          field: "status",
          oldValue: "Active",
          newValue: "Inactive",
          reason,
          details: { automatic: true, inactiveDays: idleDays, neverSignedIn, role: user.role },
        });
        const admins = await lockClient.query("SELECT userid FROM users WHERE role = 'System Administrator' AND status = 'Active'");
        await notify(lockClient, {
          recipientIds: admins.rows.map((a) => a.userid),
          type: "AccountArchived",
          entityType: "User",
          entityId: user.userid,
          message: neverSignedIn
            ? `${user.name} (${user.role}) never signed in and was archived ${idleDays} days after the account was created. Check the email address, then reactivate or recreate the account from User accounts.`
            : `${user.name} (${user.role}) was archived after ${days} days without activity. You can reactivate the account from User accounts.`,
        });
        await lockClient.query("RELEASE SAVEPOINT archive_one");
        result.archived.push({ userId: user.userid, name: user.name, role: user.role });
      } catch (err) {
        console.error(`Account archive skipped for ${c.userid}:`, err.message);
        await lockClient.query("ROLLBACK TO SAVEPOINT archive_one");
      }
    }
    return result;
  });
}

module.exports = {
  runAccountArchive,
  isInactive,
  inactiveCutoff,
  parseInactiveDays,
  readInactiveDays,
  DEFAULT_DAYS,
  NEVER_SIGNED_IN_DAYS,
  MIN_DAYS,
  MAX_DAYS,
  NEVER_ARCHIVED_ROLES,
};
