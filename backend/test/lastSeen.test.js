// C7: requireAuth remembers when someone last used the system, without slowing or breaking requests.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.SUPABASE_JWKS_URL = "http://localhost/jwks";
process.env.SUPABASE_URL = "http://localhost";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const state = { seenWrites: [], failWrites: false };
stub("jose", { createRemoteJWKSet: () => ({}), jwtVerify: async () => ({ payload: { sub: "auth-1" } }) });
stub("../src/lib/db", {
  query: async (sql, params) => {
    const text = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
    if (text.startsWith("select") && text.includes("where supabaseuserid")) {
      return { rowCount: 1, rows: [{ userid: params[0] === "auth-1" ? "user-seen-1" : "x", name: "T", username: "t", email: "t@gmail.com", role: "Purchaser", status: "Active", lockoutuntil: null }] };
    }
    if (text.includes("lastseenat = now()")) {
      state.seenWrites.push(params[0]);
      if (state.failWrites) throw new Error("db down");
      return { rowCount: 1, rows: [] };
    }
    return { rowCount: 0, rows: [] };
  },
});
const { requireAuth } = require("../src/middleware/auth");

async function request() {
  const req = { headers: { authorization: "Bearer t" } };
  let status = null;
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  await new Promise((resolve) => { requireAuth(req, res, resolve); setImmediate(() => status && resolve()); });
  return { req, status };
}

test("the last-seen stamp is written once, not on every request", async () => {
  const a = await request();
  assert.equal(a.status, null);
  await request();
  await request();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(state.seenWrites, ["user-seen-1"]);
});
