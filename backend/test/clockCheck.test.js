// N1: phone-clock tampering (lib/clockCheck.js). Pure rule + the expense flag.
const test = require("node:test");
const assert = require("node:assert/strict");

const { SLACK_MS, isClockSuspect, readLastServerSeenAt, clockSuspectReason, flagSuspectExpense } = require("../src/lib/clockCheck");

const NOW = new Date("2026-10-23T08:00:00Z"); // 16:00 in Manila
const at = (iso) => iso;

test("suspect: captured earlier than a server time the phone had already seen", () => {
  assert.equal(isClockSuspect({ capturedAt: at("2026-10-23T01:00:00Z"), lastServerSeenAt: at("2026-10-23T06:00:00Z"), now: NOW }), true);
});

test("not suspect: captured after the last server time it saw", () => {
  assert.equal(isClockSuspect({ capturedAt: at("2026-10-23T07:00:00Z"), lastServerSeenAt: at("2026-10-23T06:00:00Z"), now: NOW }), false);
});

test("2-minute slack: 2 minutes behind is fine, more than 2 minutes is suspect", () => {
  assert.equal(SLACK_MS, 120000);
  const seen = "2026-10-23T06:00:00Z";
  assert.equal(isClockSuspect({ capturedAt: "2026-10-23T05:58:00Z", lastServerSeenAt: seen, now: NOW }), false); // exactly 2 min
  assert.equal(isClockSuspect({ capturedAt: "2026-10-23T05:58:30Z", lastServerSeenAt: seen, now: NOW }), false);
  assert.equal(isClockSuspect({ capturedAt: "2026-10-23T05:57:59Z", lastServerSeenAt: seen, now: NOW }), true);
});

test("a missing, garbage or future lastServerSeenAt is ignored (never suspect)", () => {
  const capturedAt = "2026-10-23T01:00:00Z";
  for (const lastServerSeenAt of [undefined, null, "", "not a date", 12345, {}, [], "2026-10-23T09:00:00Z"]) {
    assert.equal(isClockSuspect({ capturedAt, lastServerSeenAt, now: NOW }), false, String(lastServerSeenAt));
  }
  assert.equal(readLastServerSeenAt("2026-10-23T09:00:00Z", NOW), null); // in the future
  assert.equal(readLastServerSeenAt("garbage", NOW), null);
  assert.equal(readLastServerSeenAt("2026-10-23T06:00:00Z", NOW).toISOString(), "2026-10-23T06:00:00.000Z");
});

test("an unreadable capturedAt is not called suspect", () => {
  assert.equal(isClockSuspect({ capturedAt: "garbage", lastServerSeenAt: "2026-10-23T06:00:00Z", now: NOW }), false);
  assert.equal(isClockSuspect({ capturedAt: undefined, lastServerSeenAt: "2026-10-23T06:00:00Z", now: NOW }), false);
});

test("the flag reason shows both times in Manila time", () => {
  const reason = clockSuspectReason({ capturedAt: "2026-10-23T01:00:00Z", lastServerSeenAt: "2026-10-23T06:00:00Z" });
  assert.match(reason, /9:00\s?AM/i); // 01:00Z = 09:00 Manila
  assert.match(reason, /2:00\s?PM/i); // 06:00Z = 14:00 Manila
  assert.match(reason, /Philippine time/);
});

test("expense with a turned-back clock gets one Clock_Suspect flag", async () => {
  const calls = [];
  const query = async (sql, params) => (calls.push({ sql, params }), { rows: [], rowCount: 1 });
  const written = await flagSuspectExpense({
    expenseId: "exp-1", capturedAt: "2026-10-23T01:00:00Z", lastServerSeenAt: "2026-10-23T06:00:00Z", now: NOW, query,
  });
  assert.equal(written, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO FraudFlags/);
  assert.equal(calls[0].params[0], "exp-1");
  assert.equal(calls[0].params[1], "Clock_Suspect");
});

test("a normal expense (or an old app with no lastServerSeenAt) gets no flag", async () => {
  const calls = [];
  const query = async (sql, params) => (calls.push({ sql, params }), { rows: [], rowCount: 1 });
  assert.equal(await flagSuspectExpense({ expenseId: "e", capturedAt: "2026-10-23T07:00:00Z", lastServerSeenAt: "2026-10-23T06:00:00Z", now: NOW, query }), false);
  assert.equal(await flagSuspectExpense({ expenseId: "e", capturedAt: "2026-10-23T01:00:00Z", now: NOW, query }), false);
  assert.equal(calls.length, 0);
});

test("a flag-write failure is logged and never thrown, so the saved expense stays", async () => {
  const query = async () => { throw new Error("database is down"); };
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const written = await flagSuspectExpense({
      expenseId: "exp-2", capturedAt: "2026-10-23T01:00:00Z", lastServerSeenAt: "2026-10-23T06:00:00Z", now: NOW, query,
    });
    assert.equal(written, false); // resolved, did not reject
  } finally {
    console.error = original;
  }
  assert.ok(logged.some((line) => line.includes("exp-2")));
});
