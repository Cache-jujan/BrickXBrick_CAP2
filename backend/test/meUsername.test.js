// C2: PATCH /api/me/profile. Usernames are unique ignoring case; a clash is a clear 409.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");

process.env.SUPABASE_JWKS_URL = "http://localhost/jwks";
process.env.SUPABASE_URL = "http://localhost";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const state = { updateError: null, updates: [] };

stub("jose", { createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: "auth-1" } }) });
stub("../src/lib/db", {
  query: async (sql, params) => {
    const text = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
    if (text.startsWith("select") && text.includes("where supabaseuserid")) {
      return { rowCount: 1, rows: [{ userid: "u1", name: "T", username: null, email: "t@gmail.com", role: "Purchaser", status: "Active", lockoutuntil: null }] };
    }
    if (text.startsWith("update users set username")) {
      state.updates.push({ text, params });
      if (state.updateError) throw state.updateError;
      return { rowCount: 1, rows: [{ userid: "u1", name: params[1], username: params[0], email: "t@gmail.com", role: "Purchaser" }] };
    }
    return { rowCount: 1, rows: [] };
  },
});
stub("../src/lib/supabaseAnon", { supabaseAnon: { auth: {} } });
stub("../src/lib/supabaseAdmin", { supabaseAdmin: { auth: { admin: {} } } });

const meRouter = require("../src/routes/me");

async function patchProfile(body) {
  const app = express();
  app.use(express.json());
  app.use("/api/me", meRouter);
  app.use((err, _req, res, _next) => res.status(500).json({ error: "Something went wrong." }));
  const server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me/profile`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: "Bearer x" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } finally {
    server.close();
  }
}

test("a free username is saved", async () => {
  Object.assign(state, { updateError: null, updates: [] });
  const res = await patchProfile({ username: "Juan_PM" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.user.username, "Juan_PM");
});

test("a username someone already has (any capital letters) is a 409 'already taken'", async () => {
  Object.assign(state, { updateError: Object.assign(new Error("duplicate key"), { code: "23505", constraint: "users_username_lower_uq" }), updates: [] });
  const res = await patchProfile({ username: "juan_pm" });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error, "That username is already taken.");
  assert.equal(res.body.field, "username");
});

test("a bad format never reaches the database", async () => {
  Object.assign(state, { updateError: null, updates: [] });
  for (const username of ["ab", "has space", "x".repeat(31), "juan@pm", ""]) {
    const res = await patchProfile({ username });
    assert.equal(res.status, 400, username);
  }
  assert.equal(state.updates.length, 0);
});

test("a database error that is not a username clash is not reported as one", async () => {
  Object.assign(state, { updateError: Object.assign(new Error("boom"), { code: "23505", constraint: "users_pkey" }), updates: [] });
  const res = await patchProfile({ username: "Juan_PM" });
  assert.equal(res.status, 500);
});
