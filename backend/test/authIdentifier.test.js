// C3: one sign-in field. An email (has "@") or a username (never has "@"), neither case-sensitive.
// Everything else about sign-in is unchanged: the same generic 401 for an unknown name or a wrong
// password, the dummy sign-in that burns the same time, and the failed-attempt lockout.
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

const juan = {
  userid: "u1", name: "Juan_PM.project-manager", username: "Juan_PM", email: "juanpm01@gmail.com",
  role: "Project Manager", status: "Active", lockoutuntil: null, avatarurl: null,
};
const state = { lookups: [], signIns: [], passwordOk: true, failedCounted: 0, locked: false };

stub("../src/lib/db", {
  query: async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ").trim();
    let m = /^SELECT .* FROM users WHERE (LOWER\(email\)|LOWER\(username\)) = \$1$/i.exec(text);
    if (m) {
      const column = m[1].toLowerCase();
      state.lookups.push({ column, value: params[0] });
      const hit = column === "lower(email)" ? juan.email === params[0] : juan.username.toLowerCase() === params[0];
      return hit ? { rowCount: 1, rows: [juan] } : { rowCount: 0, rows: [] };
    }
    if (/failedloginattempts \+ 1/i.test(text)) {
      state.failedCounted += 1;
      return { rowCount: 1, rows: [{ failedloginattempts: state.failedCounted, locked: state.locked }] };
    }
    return { rowCount: 1, rows: [] };
  },
});
stub("../src/lib/supabaseAnon", {
  supabaseAnon: {
    auth: {
      signInWithPassword: async ({ email }) => {
        state.signIns.push(email);
        if (email === juan.email && state.passwordOk) {
          return { data: { session: { access_token: "tok", refresh_token: "r", expires_at: 1 } }, error: null };
        }
        return { data: null, error: { message: "Invalid login credentials" } };
      },
    },
  },
});
stub("../src/routes/legal", { termsFields: async () => ({}) });

const authRouter = require("../src/routes/auth");

function reset(over = {}) {
  Object.assign(state, { lookups: [], signIns: [], passwordOk: true, failedCounted: 0, locked: false }, over);
}

async function login(body) {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  const server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

test("a username signs in, and Supabase gets that user's email", async () => {
  reset();
  const r = await login({ identifier: "Juan_PM", password: "pw" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.token, "tok");
  assert.deepEqual(state.lookups, [{ column: "lower(username)", value: "juan_pm" }]);
  assert.deepEqual(state.signIns, [juan.email]);
});

test("the username works in any case, with spaces around it", async () => {
  for (const typed of ["JUAN_PM", "juan_pm", "  jUaN_pM "]) {
    reset();
    const r = await login({ identifier: typed, password: "pw" });
    assert.equal(r.status, 200, typed);
    assert.equal(state.lookups[0].column, "lower(username)");
  }
});

test("an email still signs in, in any case, looked up by email", async () => {
  reset();
  const r = await login({ identifier: " JuanPM01@Gmail.com ", password: "pw" });
  assert.equal(r.status, 200);
  assert.deepEqual(state.lookups, [{ column: "lower(email)", value: "juanpm01@gmail.com" }]);
});

test("older clients that still send 'email' keep working", async () => {
  reset();
  assert.equal((await login({ email: "juanpm01@gmail.com", password: "pw" })).status, 200);
  reset();
  assert.equal((await login({ email: "juan_pm", password: "pw" })).status, 200);
});

test("an unknown username looks exactly like a wrong password", async () => {
  reset();
  const unknown = await login({ identifier: "nobody_here", password: "pw" });
  reset({ passwordOk: false });
  const wrong = await login({ identifier: "juan_pm", password: "bad" });
  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  assert.deepEqual(unknown.body, wrong.body);
  assert.equal(unknown.body.error, "Invalid email, username or password");
});

test("an unknown username still burns a dummy Supabase sign-in", async () => {
  reset();
  await login({ identifier: "nobody_here", password: "pw" });
  assert.deepEqual(state.signIns, ["nobody@invalid.invalid"]);
});

test("a wrong password with a username counts toward the lockout, and the lock is reported", async () => {
  reset({ passwordOk: false });
  const first = await login({ identifier: "juan_pm", password: "bad" });
  assert.equal(first.status, 401);
  assert.equal(state.failedCounted, 1);
  reset({ passwordOk: false, locked: true });
  const locked = await login({ identifier: "juan_pm", password: "bad" });
  assert.equal(locked.status, 423);
});

test("an unknown username is not counted against anyone", async () => {
  reset();
  await login({ identifier: "nobody_here", password: "pw" });
  assert.equal(state.failedCounted, 0);
});

test("an SQL-looking identifier is just an unknown name: no match, the normal generic 401", async () => {
  reset();
  const r = await login({ identifier: "' OR 1=1 --", password: "pw" });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, "Invalid email, username or password");
  assert.equal(state.lookups[0].value, "' or 1=1 --", "passed as a parameter, never joined into the SQL");
});

test("an identifier longer than any email is answered like a miss without a lookup", async () => {
  reset();
  const r = await login({ identifier: "a".repeat(400), password: "pw" });
  assert.equal(r.status, 401);
  assert.equal(state.lookups.length, 0);
});

test("a missing identifier or password is a 400, a non-text one too", async () => {
  reset();
  assert.equal((await login({ identifier: "", password: "pw" })).status, 400);
  assert.equal((await login({ identifier: "juan_pm" })).status, 400);
  assert.equal((await login({ identifier: { $ne: "" }, password: "pw" })).status, 400);
  assert.equal(state.lookups.length, 0);
});
