// clockCheck.js: N1 phone-clock tampering.
//
// An offline item is stamped with the PHONE's clock (capturedAt). To catch a
// clock turned back, the phone also sends lastServerSeenAt: the newest SERVER
// time it ever heard (from the Date header of an API answer). A real clock can't
// be earlier than a moment the phone already saw on the server, so
//
//     clockSuspect  =  capturedAt  <  lastServerSeenAt  -  2 minutes
//
// The server's own arrival time (submittedAt / createdAt, DEFAULT NOW()) is the
// truth; this helper only decides whether to trust capturedAt.
//
// Pure: no database, no clock of its own. An old app version sends no
// lastServerSeenAt, and a value that is missing, unparseable or in the future
// is ignored (never suspect), so those phones are simply not checked.

const SLACK_MS = 2 * 60 * 1000; // normal drift between phone and server

const CLOCK_SUSPECT_FLAG = "Clock_Suspect";

function toDate(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The usable lastServerSeenAt as a Date, or null when it must be ignored:
 * missing, unparseable, or later than `now` (a future "server time" can't be real).
 */
function readLastServerSeenAt(value, now = new Date()) {
  const date = toDate(value);
  if (!date) return null;
  return date.getTime() > now.getTime() ? null : date;
}

/**
 * isClockSuspect({ capturedAt, lastServerSeenAt, now? }) -> boolean
 * true when the phone claims a time earlier than a server time it had already seen.
 */
function isClockSuspect({ capturedAt, lastServerSeenAt, now = new Date() }) {
  const captured = toDate(capturedAt);
  const seen = readLastServerSeenAt(lastServerSeenAt, now);
  if (!captured || !seen) return false;
  return captured.getTime() < seen.getTime() - SLACK_MS;
}

const MANILA = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "Oct 23, 2026, 9:00 AM" in Philippine time. */
function manilaText(value) {
  const date = toDate(value);
  return date ? MANILA.format(date) : "unknown";
}

/** The PM-facing reason stored on the Clock_Suspect flag: both times, Manila time. */
function clockSuspectReason({ capturedAt, lastServerSeenAt }) {
  return (
    `The phone's clock looks turned back. The phone says this was recorded at ${manilaText(capturedAt)}, ` +
    `but it had already heard the server say it was ${manilaText(lastServerSeenAt)} (Philippine time).`
  );
}

/**
 * flagSuspectExpense({ expenseId, capturedAt, lastServerSeenAt, now?, query? }) -> boolean
 * Writes a Clock_Suspect FraudFlag for the PM queue when the clock is suspect.
 * Returns true when a flag was written. NEVER throws: the expense is already
 * committed, so a failed flag write is logged and the expense stays.
 */
async function flagSuspectExpense({ expenseId, capturedAt, lastServerSeenAt, now = new Date(), query }) {
  if (!isClockSuspect({ capturedAt, lastServerSeenAt, now })) return false;
  try {
    const runQuery = query || require("./db").query;
    await runQuery(
      `INSERT INTO FraudFlags (expenseID, flagType, reason, flaggedBy, resolution)
       VALUES ($1, $2, $3, 'system', 'Pending')`,
      [expenseId, CLOCK_SUSPECT_FLAG, clockSuspectReason({ capturedAt, lastServerSeenAt })]
    );
    return true;
  } catch (error) {
    console.error(`Expense ${expenseId}: could not record the Clock_Suspect flag:`, error);
    return false;
  }
}

module.exports = {
  SLACK_MS,
  CLOCK_SUSPECT_FLAG,
  readLastServerSeenAt,
  isClockSuspect,
  clockSuspectReason,
  flagSuspectExpense,
};
