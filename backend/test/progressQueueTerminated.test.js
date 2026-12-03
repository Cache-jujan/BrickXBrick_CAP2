// GET /api/tasks/progress-log: submissions on a terminated project are not listed, because the
// server refuses every review there (PROJECT_TERMINATED) and the card could never be cleared.
// The route runs for real; the database and auth are fakes.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const state = { me: { id: "pm-1", role: "Project Manager" }, sql: [] };
stub("../src/lib/db", {
  query: async (sql) => {
    state.sql.push(String(sql).replace(/\s+/g, " ").trim());
    return { rowCount: 0, rows: [] };
  },
  withTransaction: async () => { throw new Error("listing must not write"); },
});
stub("../src/middleware/auth", { requireAuth: (req, _res, next) => ((req.user = state.me), next()) });
const tasksRouter = require("../src/routes/tasks");

async function get(path) {
  const app = express();
  app.use("/api/tasks", tasksRouter);
  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

test("the PM queue leaves out submissions on a terminated project", async () => {
  state.me = { id: "pm-1", role: "Project Manager" };
  state.sql.length = 0;
  const res = await get("/api/tasks/progress-log");
  assert.equal(res.status, 200);
  assert.match(state.sql[0], /p\.status <> 'Cancelled'/);
});

test("the GM escalated list leaves out terminated projects too", async () => {
  state.me = { id: "gm-1", role: "General Manager" };
  state.sql.length = 0;
  const res = await get("/api/tasks/progress-log");
  assert.equal(res.status, 200);
  assert.match(state.sql[0], /reviewEscalatedAt IS NOT NULL AND p\.status <> 'Cancelled'/);
});
