// N1: the phone remembers the server's time, queued rows carry it, and the sync
// payload sends it. Run from mobile/:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
const shim = await import("./expo-sqlite-shim.mjs");
const { fs } = await import("./file-system-shim.mjs");
const { setSession, refresh } = await import("./auth-shim.mjs");
const q = await import("../db.js");
const clock = await import("../server-clock.js");
const { syncAllPending } = await import("../sync.js");

const SM = { token: "t", user: { id: "sm-1", role: "Site Manager" } };
const PURCHASER = { token: "t", user: { id: "p-1", role: "Purchaser" } };
const PROJECT = "00000000-0000-4000-8000-0000000000aa";
let n = 0;
const uid = () => `00000000-0000-4000-8000-${String(++n + 5000).padStart(12, "0")}`;
const reply = (date) => ({ ok: true, status: 200, headers: { get: (name) => (name.toLowerCase() === "date" ? date : null) } });

const batches = [];
function setup(session) {
  shim.resetShim();
  q.initDb();
  fs.reset();
  batches.length = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    batches.push(body);
    return { ok: true, status: 200, json: async () => ({ syncedIds: body.items.map((i) => i.uuid), rejected: [] }) };
  };
  setSession(session);
  refresh.outcome = "unavailable";
}

test("recordServerTime saves the Date header; only a NEWER server time replaces it", () => {
  setup(SM);
  assert.equal(clock.getLastServerSeenAt(), null); // never reached the server
  assert.equal(clock.recordServerTime(reply("Fri, 23 Oct 2026 06:00:00 GMT"), 111), true);
  assert.equal(clock.getLastServerSeenAt(), "2026-10-23T06:00:00.000Z");
  assert.deepEqual(clock.readServerClock(), { serverTimeMs: Date.parse("2026-10-23T06:00:00Z"), deviceTimeMs: 111 });
  assert.equal(clock.recordServerTime(reply("Fri, 23 Oct 2026 05:00:00 GMT"), 222), false); // older: ignored
  assert.equal(clock.getLastServerSeenAt(), "2026-10-23T06:00:00.000Z");
  assert.equal(clock.recordServerTime(reply("Fri, 23 Oct 2026 07:30:00 GMT"), 333), true);
  assert.equal(clock.getLastServerSeenAt(), "2026-10-23T07:30:00.000Z");
});

test("a response with no or a garbage Date header, or a failed one, changes nothing", () => {
  setup(SM);
  assert.equal(clock.recordServerTime(reply(null)), false);
  assert.equal(clock.recordServerTime(reply("not a date")), false);
  assert.equal(clock.recordServerTime({ ok: false, headers: { get: () => "Fri, 23 Oct 2026 06:00:00 GMT" } }), false);
  assert.equal(clock.recordServerTime(undefined), false);
  assert.equal(clock.getLastServerSeenAt(), null);
});

test("queued rows carry last_server_seen_at (null if the phone never reached the server)", () => {
  setup(SM);
  assert.equal(q.queueExpense(uid(), { vendorName: "A" }), true);
  assert.equal(q.getPendingExpenses()[0].last_server_seen_at, null);

  clock.recordServerTime(reply("Fri, 23 Oct 2026 06:00:00 GMT"));
  const expenseId = uid();
  q.queueExpense(expenseId, { vendorName: "B" });
  fs.existing.add("/docs/t.jpg");
  const updateId = uid();
  q.queueTaskUpdate({ updateId, taskId: "t-1", userId: "sm-1", photoPath: "/docs/t.jpg", note: "x" });
  const clientId = uid();
  q.queueCheckin({
    clientId, userId: "sm-1", projectId: PROJECT, checkinDate: "2026-10-23", slot: "Morning",
    capturedAt: "2026-10-23T01:00:00.000Z", siteStatus: "On Track", summary: "ok",
  });

  const seen = "2026-10-23T06:00:00.000Z";
  assert.equal(q.getPendingExpenses().find((r) => r.uuid === expenseId).last_server_seen_at, seen);
  assert.equal(q.getPendingTaskUpdates("sm-1")[0].last_server_seen_at, seen);
  assert.equal(q.getPendingCheckins("sm-1")[0].last_server_seen_at, seen);
});

test("initDb adds the column to tables an older app version created", () => {
  setup(SM);
  const raw = shim.rawDb();
  for (const table of ["offline_expenses", "offline_task_updates", "offline_checkins"]) {
    raw.exec(`ALTER TABLE ${table} DROP COLUMN last_server_seen_at;`);
  }
  q.initDb();
  q.initDb(); // safe on every start
  for (const table of ["offline_expenses", "offline_task_updates", "offline_checkins"]) {
    assert.ok(raw.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === "last_server_seen_at"), table);
  }
});

test("the sync payload sends capturedAt and lastServerSeenAt; the batch answer's Date is remembered", async () => {
  setup(SM);
  clock.recordServerTime(reply("Fri, 23 Oct 2026 06:00:00 GMT"));
  const clientId = uid();
  q.queueCheckin({
    clientId, userId: "sm-1", projectId: PROJECT, checkinDate: "2026-10-23", slot: "Morning",
    capturedAt: "2026-10-23T01:00:00.000Z", siteStatus: "On Track", summary: "ok",
  });
  await syncAllPending({ ensureFreshToken: async () => {} });
  const item = batches[0].items[0];
  assert.equal(item.type, "daily_checkin");
  assert.equal(item.capturedAt, "2026-10-23T01:00:00.000Z");
  assert.equal(item.lastServerSeenAt, "2026-10-23T06:00:00.000Z");
});

test("lastServerSeenAt is left OUT when the phone never reached the server", async () => {
  setup(PURCHASER);
  q.queueExpense(uid(), { vendorName: "A" });
  await syncAllPending({ ensureFreshToken: async () => {} });
  const item = batches[0].items[0];
  assert.ok(item.capturedAt);
  assert.ok(!("lastServerSeenAt" in item));
});
