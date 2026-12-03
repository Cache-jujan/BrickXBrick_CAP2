// C4: replays what the panel tried live, so these protections cannot quietly break later.
//   1. <ScRIPt>alert(1)</ScRIPt> as a name is stored and returned as plain text, never changed or run
//   2. a 4,000-character paste into the client name is refused, naming the field
//   3. 10 spaces count as blank
//   4. a login email of  ' OR 1=1 --  gets the normal generic 401
//   5. runs of spaces inside a one-line field collapse ("Juan          Cruz")
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

process.env.SUPABASE_JWKS_URL = "http://localhost/jwks";
process.env.SUPABASE_URL = "http://localhost";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const loginSql = [];
stub("../src/lib/db", {
  query: async (sql, params = []) => {
    loginSql.push({ sql: String(sql), params });
    return { rowCount: 0, rows: [] };
  },
});
const burned = [];
stub("../src/lib/supabaseAnon", {
  supabaseAnon: { auth: { signInWithPassword: async (creds) => { burned.push(creds.email); return { data: null, error: { message: "no" } }; } } },
});
stub("../src/routes/legal", { termsFields: async () => ({}) });

const { text, InputError, LIMITS } = require("../src/lib/inputRules");
const { validateProjectBody } = require("../src/routes/projects");
const authRouter = require("../src/routes/auth");

const SCRIPT = "<ScRIPt>alert(1)</ScRIPt>";
const GOOD_PROJECT = {
  name: "Casa Verde", clientName: "Maria Santos", municipality: "Cebu City", projectType: "Residential Building",
  budget: 0, startDate: "2026-12-01", constructionStartDate: "2026-12-15", endDate: "2027-06-01",
};

function fieldErrorsOf(body) {
  try {
    validateProjectBody(body);
  } catch (err) {
    return err.details?.fieldErrors || [{ field: null, message: err.message }];
  }
  return [];
}

// 1. script tags are only text

test("a script tag as a project name is stored exactly as typed, as plain text", () => {
  const fields = validateProjectBody({ ...GOOD_PROJECT, name: SCRIPT });
  assert.equal(fields.name, SCRIPT);
});

test("a script tag as a ticket subject or note stays the same plain text", () => {
  assert.equal(text(SCRIPT, { field: "subject", max: LIMITS.ticketSubject }), SCRIPT);
  assert.equal(text(SCRIPT, { field: "note", max: LIMITS.note, multiline: true }), SCRIPT);
});

test("the web app and the phone app never render typed text as HTML (no innerHTML anywhere)", () => {
  const root = path.join(__dirname, "../..");
  const bad = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx?|tsx?)$/.test(entry.name) && /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(fs.readFileSync(full, "utf8"))) bad.push(full);
    }
  })(path.join(root, "frontend/src"));
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx?|tsx?)$/.test(entry.name) && /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(fs.readFileSync(full, "utf8"))) bad.push(full);
    }
  })(path.join(root, "mobile/app"));
  assert.deepEqual(bad, []);
});

// 2. long paste

test("a 4,000-character paste into the client name is refused with the field named", () => {
  const errors = fieldErrorsOf({ ...GOOD_PROJECT, clientName: "x".repeat(4000) });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].field, "clientName");
  assert.match(errors[0].message, /Client name must be 150 characters or fewer/);
});

test("a 4,000-character paste into the project name, a description and a note is refused too", () => {
  assert.equal(fieldErrorsOf({ ...GOOD_PROJECT, name: "x".repeat(4000) })[0].field, "name");
  assert.equal(fieldErrorsOf({ ...GOOD_PROJECT, description: "x".repeat(4000) })[0].field, "description");
  assert.throws(() => text("x".repeat(4000), { field: "note", label: "Note", max: LIMITS.note, multiline: true }), InputError);
});

// 3. blank

test("10 spaces are blank: a required field refuses them", () => {
  const errors = fieldErrorsOf({ ...GOOD_PROJECT, name: " ".repeat(10) });
  assert.equal(errors[0].field, "name");
  assert.match(errors[0].message, /required/);
  assert.throws(() => text("          ", { field: "subject", label: "Subject", required: true }), /Subject is required/);
  assert.equal(text("          ", { field: "subject" }), null);
});

test("tabs, line breaks and non-breaking spaces alone are blank too", () => {
  assert.equal(text("\t\n  \r\n", { field: "x" }), null);
});

// 4. SQL

async function login(identifier) {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  const server = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: identifier, password: "x" }),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

test("login with ' OR 1=1 -- as the email gets the normal generic 401", async () => {
  loginSql.length = 0;
  const attack = await login("' OR 1=1 --");
  const ordinary = await login("nobody@gmail.com");
  assert.equal(attack.status, 401);
  assert.deepEqual(attack.body, ordinary.body);
  assert.equal(attack.body.error, "Invalid email, username or password");
});

test("the login lookup is parameterized: the attack text only ever travels as a value", async () => {
  loginSql.length = 0;
  await login("a@b.com' OR '1'='1");
  assert.ok(loginSql.length > 0);
  for (const { sql, params } of loginSql) {
    assert.ok(!sql.includes("1'='1"), "attack text is not inside the SQL");
    assert.ok(/\$1/.test(sql));
    assert.equal(params[0], "a@b.com' or '1'='1");
  }
});

// 5. repeated spaces

test("repeated spaces inside a one-line field collapse to one", () => {
  assert.equal(text("Juan          Cruz", { field: "name" }), "Juan Cruz");
  assert.equal(text("  Casa   Verde \t Phase  2 ", { field: "name" }), "Casa Verde Phase 2");
  assert.equal(validateProjectBody({ ...GOOD_PROJECT, clientName: "Maria     Santos" }).clientName, "Maria Santos");
});

test("multi-line fields keep their own spacing and line breaks", () => {
  assert.equal(text("line one\n\nline  two", { field: "d", multiline: true }), "line one\n\nline  two");
});
