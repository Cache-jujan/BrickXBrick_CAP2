// The proof of a client payment (migration 073): POST /api/projects/:id/contract/payments/:paymentId/proof.
//
// The route runs for real; the database, auth and the BOM price are replaced and R2 is a fake
// S3 client, so no network or credentials are needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { S3Client } = require("@aws-sdk/client-s3");

process.env.R2_ACCOUNT_ID = "acct";
process.env.R2_ACCESS_KEY = "key";
process.env.R2_SECRET_KEY = "secret";
process.env.R2_BUCKET = "bucket";
process.env.R2_PUBLIC_BASE_URL = "https://files.example.com";

function stub(relative, exports) {
  const file = require.resolve(relative);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const CONTRACT_ID = "22222222-2222-4222-8222-222222222222";
const PAYMENT_ID = "33333333-3333-4333-8333-333333333333";
const GM = { id: "44444444-4444-4444-8444-444444444444", role: "General Manager" };
const PM = { id: "55555555-5555-4555-8555-555555555555", role: "Project Manager" };

const world = { me: GM, projectStatus: "Active", payment: null, audit: [], updates: [], failUpdate: false };

function freshPayment(overrides = {}) {
  return {
    paymentid: PAYMENT_ID, kind: "Down Payment", amount: "560000.00", receivedon: "2026-12-03", referenceno: "OR-1",
    workdonepercent: null, note: null, proofurl: null, recordedat: new Date("2026-12-03T01:00:00Z"),
    recordedbyname: "Carl", voidedat: null, voidreason: null, voidedbyname: null, ...overrides,
  };
}

async function fakeQuery(sql, params = []) {
  const q = String(sql).replace(/\s+/g, " ").trim().toLowerCase();
  if (q.startsWith("select projectid, name, status")) {
    return { rowCount: 1, rows: [{ projectid: PROJECT_ID, name: "Flores Residence", status: world.projectStatus, budget: "2800000", clientname: "Carina Flores", siteaddress: "Casili", municipality: "Consolacion", projectmanagerid: PM.id }] };
  }
  if (q.startsWith("select voidedat, proofurl, amount::text")) {
    const found = params[0] === PAYMENT_ID && world.payment;
    return found ? { rowCount: 1, rows: [{ voidedat: world.payment.voidedat, proofurl: world.payment.proofurl, amount: world.payment.amount, kind: world.payment.kind }] } : { rowCount: 0, rows: [] };
  }
  if (q.startsWith("update clientpayments set proofurl")) {
    if (world.failUpdate) throw new Error("db down");
    world.updates.push(params);
    world.payment.proofurl = params[1];
    return { rowCount: 1, rows: [] };
  }
  if (q.startsWith("insert into audit_events")) {
    const [actorId, actorRole, action, entityType, entityId, projectId, field, , newValue, , details] = params;
    world.audit.push({ actorId, actorRole, action, entityType, entityId, projectId, field, newValue, details: details && JSON.parse(details) });
    return { rowCount: 1, rows: [{ eventid: "evt-1" }] };
  }
  if (q.startsWith("select c.contractid")) {
    return {
      rowCount: 1,
      rows: [{
        contractid: CONTRACT_ID, projectid: PROJECT_ID, contractref: "C-1", contractdate: "2026-11-01", ownername: "Carina Flores",
        contractorname: "JJC-R", contractorrep: null, contractoraddress: null, scope: null, sitelocation: null,
        contractamount: "2800000", downpaymentpercent: "20", retentionpercent: "10", durationworkingdays: 120, warrantymonths: 12,
        sourcefilename: null, createdat: new Date(), updatedat: new Date(), createdbyname: "Carl", updatedbyname: null,
      }],
    };
  }
  if (q.startsWith("select p.paymentid")) return { rowCount: 1, rows: world.payment ? [world.payment] : [] };
  if (q.startsWith("select coalesce((select sum(amount)")) return { rowCount: 1, rows: [{ spent: "0", progress: null }] };
  throw new Error(`unexpected query: ${q}`);
}

stub("../src/lib/db", { query: fakeQuery, withTransaction: async (fn) => fn({ query: fakeQuery }) });
stub("../src/middleware/auth", { requireAuth: (req, _res, next) => { req.user = world.me; next(); } });
stub("../src/routes/bom", { agreedPrice: async () => ({ approved: true, price: 2800000 }) });

const sent = [];
S3Client.prototype.send = async function fakeSend(command) {
  sent.push(command);
  return {};
};
const puts = () => sent.filter((c) => c.constructor.name === "PutObjectCommand");
const deletes = () => sent.filter((c) => c.constructor.name === "DeleteObjectCommand");

const contractRouter = require("../src/routes/contract");

// Real file headers: the route checks the bytes, not just the declared type.
const { JPEG, PNG, PDF } = require("./helpers/realFiles");

function reset(overrides = {}) {
  world.me = GM;
  world.projectStatus = "Active";
  world.payment = freshPayment(overrides);
  world.audit.length = 0;
  world.updates.length = 0;
  world.failUpdate = false;
  sent.length = 0;
}

async function upload({ id = PAYMENT_ID, buffer, type = "image/jpeg", name = "slip.jpg", field = "proof" } = {}) {
  const app = express();
  app.use(express.json());
  app.use("/api/projects/:projectId/contract", contractRouter);
  const server = await new Promise((resolve) => {
    const s = http.createServer(app).listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const form = new FormData();
    if (buffer) form.append(field, new Blob([buffer], { type }), name);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/projects/${PROJECT_ID}/contract/payments/${id}/proof`, { method: "POST", body: form });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("the GM attaches a photo: it is stored privately, linked to the payment and audited", async () => {
  reset();
  const { status, body } = await upload({ buffer: JPEG });
  assert.equal(status, 201);
  assert.equal(puts().length, 1);
  assert.match(puts()[0].input.Key, /^payment-proofs\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(puts()[0].input.ContentType, "image/jpeg");
  assert.equal(world.updates.length, 1);
  assert.equal(world.updates[0][1], `https://files.example.com/${puts()[0].input.Key}`);
  assert.equal(body.payments[0].proofUrl, world.updates[0][1]);
  assert.equal(world.audit.length, 1);
  assert.equal(world.audit[0].action, "payment_proof_added");
  assert.equal(world.audit[0].entityType, "Payment");
  assert.equal(world.audit[0].entityId, PAYMENT_ID);
  assert.equal(world.audit[0].projectId, PROJECT_ID);
  assert.equal(world.audit[0].actorRole, "General Manager");
  assert.equal(world.audit[0].details.kind, "Down Payment");
  assert.equal(world.audit[0].details.amount, 560000);
});

test("a PNG and a PDF are accepted too", async () => {
  reset();
  assert.equal((await upload({ buffer: PNG, type: "image/png", name: "slip.png" })).status, 201);
  assert.match(puts()[0].input.Key, /\.png$/);
  reset();
  assert.equal((await upload({ buffer: PDF, type: "application/pdf", name: "slip.pdf" })).status, 201);
  assert.match(puts()[0].input.Key, /\.pdf$/);
  assert.equal(puts()[0].input.ContentType, "application/pdf");
});

test("another file type is refused before anything is stored", async () => {
  reset();
  const res = await upload({ buffer: Buffer.from("hello"), type: "text/plain", name: "note.txt" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /JPG, PNG, WebP or PDF/);
  assert.equal(puts().length, 0);
  assert.equal(world.updates.length, 0);
});

test("a file whose bytes do not match its type (a renamed text file) is refused", async () => {
  reset();
  const res = await upload({ buffer: Buffer.from("<html>not a picture</html>"), type: "image/jpeg", name: "slip.jpg" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /not a real/);
  assert.equal(puts().length, 0);
});

test("a PDF with JavaScript is refused and never reaches storage", async () => {
  reset();
  const { PDFDocument, PDFName, PDFString } = require("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  doc.catalog.set(PDFName.of("OpenAction"), doc.context.register(doc.context.obj({ S: "JavaScript", JS: PDFString.of("app.alert(1)") })));
  const res = await upload({ buffer: Buffer.from(await doc.save()), type: "application/pdf", name: "slip.pdf" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /scripts, embedded files or auto-run/);
  assert.equal(puts().length, 0);
  assert.equal(world.updates.length, 0);
});

test("data hidden behind a photo is cut off before it is stored", async () => {
  reset();
  const hidden = Buffer.from("<script>alert(document.cookie)</script>");
  const res = await upload({ buffer: Buffer.concat([JPEG, hidden]) });
  assert.equal(res.status, 201);
  assert.equal(puts().length, 1);
  assert.equal(puts()[0].input.Body.includes(hidden), false);
});

test("a file over 10 MB is refused and never reaches storage", async () => {
  reset();
  const big = Buffer.concat([JPEG, Buffer.alloc(10 * 1024 * 1024, 1)]);
  const res = await upload({ buffer: big });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /10 MB/);
  assert.equal(puts().length, 0);
});

test("no file, or a file in the wrong field, is a 400", async () => {
  reset();
  assert.equal((await upload({})).status, 400);
  const wrongField = await upload({ buffer: JPEG, field: "file" });
  assert.equal(wrongField.status, 400);
  assert.equal(puts().length, 0);
});

test("only the General Manager can attach a proof", async () => {
  reset();
  world.me = PM;
  const res = await upload({ buffer: JPEG });
  assert.equal(res.status, 403);
  assert.equal(puts().length, 0);
  assert.equal(world.updates.length, 0);
});

test("a payment that already has a proof keeps it: a second upload is a 409 and stores nothing", async () => {
  reset({ proofurl: "https://files.example.com/payment-proofs/old.jpg" });
  const res = await upload({ buffer: JPEG });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /void the payment/);
  assert.equal(puts().length, 0);
  assert.equal(world.payment.proofurl, "https://files.example.com/payment-proofs/old.jpg");
});

test("a voided payment, an unknown payment and a bad id are refused", async () => {
  reset({ voidedat: new Date(), voidreason: "wrong", voidedbyname: "GM" });
  assert.equal((await upload({ buffer: JPEG })).status, 409);
  reset();
  assert.equal((await upload({ id: "66666666-6666-4666-8666-666666666666", buffer: JPEG })).status, 404);
  assert.equal((await upload({ id: "not-an-id", buffer: JPEG })).status, 404);
  assert.equal(puts().length, 0);
});

test("a cancelled project takes no new proofs", async () => {
  reset();
  world.projectStatus = "Cancelled";
  assert.equal((await upload({ buffer: JPEG })).status, 409);
  assert.equal(puts().length, 0);
});

test("if saving fails after the upload, the stored file is removed again", async () => {
  reset();
  world.failUpdate = true;
  const res = await upload({ buffer: JPEG });
  assert.equal(res.status, 500);
  assert.equal(puts().length, 1);
  assert.equal(deletes().length, 1);
  assert.equal(deletes()[0].input.Key, puts()[0].input.Key);
  assert.equal(world.audit.length, 0);
});
