const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { httpError, notifyProject } = require("../lib/projectRules");
const { parseBomWorkbook } = require("../lib/bomImport");
const { bomContractWarning } = require("../lib/contractRules");
const { text } = require("../lib/inputRules");
const {
  laborModeOf,
  sectionTotals,
  bomTotals,
  buildBomWarnings,
  validateBomPayload,
  approvalProblems,
  validateClientAgreement,
  validateEscalation,
  budgetWithEscalation,
  categoryOf,
  round2,
} = require("../lib/bomRules");
const { GENERIC_ERROR_MESSAGE } = require("../lib/errorMessages");
const { recordAudit, recordAudits, diffFields } = require("../lib/audit");
const { bomChangeEvents, bomImportEvent } = require("../lib/bomAudit");

const router = express.Router({ mergeParams: true });
router.use(requireAuth);

const GM = "General Manager";
const PM = "Project Manager";
const EDITABLE_PROJECT_STATUSES = ["Draft", "Active"];
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || "").toLowerCase();
    if (!name.endsWith(".xlsx")) {
      return cb(httpError(400, "This file type is not accepted. Please use an Excel file that ends in .xlsx. Older .xls files and .xlsm files will not work. In Excel, choose Save As and pick \"Excel Workbook (.xlsx)\"."));
    }
    if (![XLSX_MIME, "application/octet-stream", ""].includes(file.mimetype)) {
      return cb(httpError(400, "This file type is not accepted. Please use an Excel file that ends in .xlsx."));
    }
    cb(null, true);
  },
});

function sendError(res, err) {
  if (err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE" ? "This file is too big. The most we can take is 5 MB. Remove extra pictures or pages, then try again." : err.message;
    return res.status(400).json({ error: message });
  }
  if (err.code === "23503" && !err.status) {
    return res.status(409).json({
      error: "Some BOM items are already used by Material Requests, so they can't be removed. Edit them instead.",
    });
  }
  if (!err.status) console.error("BOM route error:", err);
  res.status(err.status || 500).json({ error: err.status ? err.message : GENERIC_ERROR_MESSAGE, ...(err.details || {}) });
}

// DATE columns come back as JS Dates at local midnight; send plain YYYY-MM-DD.
function isoDay(value) {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (x) => String(x).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

const runnerOf = (target) => (typeof target === "function" ? target : (t, p) => target.query(t, p));
const n = (v) => (v === null || v === undefined ? null : Number(v));

// Project budget on approval: the signed total from the file when it has
// one, otherwise the computed BOM total.
function budgetFor(statedTotal, computedTotal) {
  return statedTotal !== null && statedTotal !== undefined && statedTotal > 0 ? round2(statedTotal) : computedTotal;
}

async function loadProject(target, projectId, { lock = false } = {}) {
  if (!UUID_RE.test(String(projectId))) throw httpError(404, "Project not found");
  const result = await runnerOf(target)(
    `SELECT projectid, name, status, budget, projectmanagerid, sitemanagerid,
            to_char(constructionstartdate, 'YYYY-MM-DD') AS constructionstartdate
       FROM projects WHERE projectid = $1::uuid${lock ? " FOR UPDATE" : ""}`,
    [projectId]
  );
  if (result.rowCount === 0) throw httpError(404, "Project not found");
  return result.rows[0];
}

function assertCanView(project, user) {
  if (user.role === GM) return;
  if (user.role === PM && project.projectmanagerid === user.id) return;
  throw httpError(403, "You do not have access to this project's BOM");
}

function assertProjectEditable(project) {
  if (!EDITABLE_PROJECT_STATUSES.includes(project.status)) {
    throw httpError(409, `The BOM of a ${project.status} project can't be changed`);
  }
}

async function loadBomRow(target, projectId, { lock = false } = {}) {
  const result = await runnerOf(target)(
    `SELECT b.*, ua.name AS approvedbyname, ur.name AS reopenedbyname
       FROM boms b
       LEFT JOIN users ua ON ua.userid = b.approvedby
       LEFT JOIN users ur ON ur.userid = b.reopenedby
      WHERE b.projectid = $1::uuid${lock ? " FOR UPDATE OF b" : ""}`,
    [projectId]
  );
  return result.rows[0] || null;
}

// Sections with their items, in file order. inUse = referenced by a ticket.
async function loadSections(target, bomId) {
  const run = runnerOf(target);
  const sections = await run(
    `SELECT sectionid, name, subheading, sortorder, laborrate, laboramount,
            laborincludedinitems, statedmaterialtotal, statedlaboramount, costcategory
       FROM bomsections WHERE bomid = $1::uuid ORDER BY sortorder`,
    [bomId]
  );
  const items = await run(
    `SELECT i.bomitemid, i.sectionid, i.sortorder, i.description, i.quantity, i.unit,
            i.unitcost, i.estimatedcost,
            EXISTS (SELECT 1 FROM tickets t WHERE t.bomitemid = i.bomitemid) AS inuse
       FROM bomitems i
       JOIN bomsections s ON s.sectionid = i.sectionid
      WHERE s.bomid = $1::uuid
      ORDER BY s.sortorder, i.sortorder`,
    [bomId]
  );
  return sections.rows.map((s) => ({
    sectionId: s.sectionid,
    name: s.name,
    subheading: s.subheading,
    costCategory: categoryOf({ costCategory: s.costcategory }),
    laborRate: n(s.laborrate),
    laborAmount: n(s.laboramount),
    laborIncludedInItems: s.laborincludedinitems,
    statedMaterialTotal: n(s.statedmaterialtotal),
    statedLaborAmount: n(s.statedlaboramount),
    items: items.rows
      .filter((i) => i.sectionid === s.sectionid)
      .map((i) => ({
        bomItemId: i.bomitemid,
        description: i.description,
        quantity: n(i.quantity),
        unit: i.unit,
        unitCost: n(i.unitcost),
        estimatedCost: n(i.estimatedcost),
        inUse: i.inuse,
      })),
  }));
}

// Adviser item 6: the budget the project gets on approval. The price agreed
// with the client (the file's signed total, or the computed BOM total) plus
// the escalation allowance for construction-year price increases.
function budgetBreakdown(bom, sections) {
  const contractPrice = budgetFor(n(bom.statedtotal), bomTotals(sections).total);
  return budgetWithEscalation(contractPrice, n(bom.escalationrate) || 0);
}

function warningsFor(bom, sections, project) {
  return buildBomWarnings(sections, {
    statedTotal: n(bom.statedtotal),
    escalationRate: n(bom.escalationrate) || 0,
    constructionStartDate: project.constructionstartdate || null,
  });
}

// A recorded contract whose amount is not this BOM's total. Only asked while the
// BOM is a draft: that is when approving it would set the agreed price.
async function contractWarnings(target, project, bom, contractPrice) {
  if (bom.status === "Approved") return [];
  const found = await runnerOf(target)(
    "SELECT contractamount::text AS contractamount FROM projectcontracts WHERE projectid = $1::uuid",
    [project.projectid]
  );
  if (found.rowCount === 0) return [];
  const warning = bomContractWarning(Number(found.rows[0].contractamount), contractPrice);
  return warning ? [warning] : [];
}

async function buildResponse(target, project) {
  const bom = await loadBomRow(target, project.projectid);
  const base = { projectId: project.projectid, projectStatus: project.status, projectBudget: n(project.budget) };
  if (!bom) return { ...base, bom: null };
  const sections = await loadSections(target, bom.bomid);
  const budget = budgetBreakdown(bom, sections);
  return {
    ...base,
    bom: {
      bomId: bom.bomid,
      status: bom.status,
      sourceFileName: bom.sourcefilename,
      statedTotal: n(bom.statedtotal),
      createdAt: bom.createdat,
      updatedAt: bom.updatedat,
      approvedAt: bom.approvedat,
      approvedByName: bom.approvedbyname,
      // adviser item 5: the client's agreement, recorded at approval
      clientAgreedOn: isoDay(bom.clientagreedon),
      clientAgreedBy: bom.clientagreedby ?? null,
      agreementRef: bom.agreementref ?? null,
      reopenedAt: bom.reopenedat,
      reopenedByName: bom.reopenedbyname,
      revisionNote: bom.revisionnote,
      sections: sections.map((s) => ({ ...s, laborMode: laborModeOf(s), totals: sectionTotals(s) })),
      totals: bomTotals(sections),
      escalationRate: n(bom.escalationrate) || 0,
      escalationNote: bom.escalationnote ?? null,
      // { contractPrice, escalationRate, escalationAllowance, targetBudget }
      budget,
      budgetOnApproval: budget.targetBudget,
      warnings: [
        ...warningsFor(bom, sections, project),
        ...(await contractWarnings(target, project, bom, budget.contractPrice)),
      ],
    },
  };
}

async function insertSection(client, bomId, s, sortOrder) {
  // One labor mode only (matches the bomsections_labor_one_mode check).
  const laborRate = s.laborIncludedInItems ? null : s.laborRate ?? null;
  const laborAmount = s.laborIncludedInItems || laborRate !== null ? null : s.laborAmount ?? null;
  const result = await client.query(
    `INSERT INTO bomsections (bomid, name, subheading, sortorder, laborrate, laboramount,
                              laborincludedinitems, statedmaterialtotal, statedlaboramount, costcategory)
     VALUES ($1::uuid, $2, $3, $4::int, $5::numeric, $6::numeric, $7::boolean, $8::numeric, $9::numeric, $10)
     RETURNING sectionid`,
    [
      bomId,
      s.name,
      s.subheading ?? null,
      sortOrder,
      laborRate,
      laborAmount,
      Boolean(s.laborIncludedInItems),
      s.statedMaterialTotal ?? null,
      s.statedLaborAmount ?? null,
      categoryOf(s),
    ]
  );
  return result.rows[0].sectionid;
}

async function insertItem(client, sectionId, it, sortOrder) {
  await client.query(
    `INSERT INTO bomitems (sectionid, sortorder, description, quantity, unit, unitcost)
     VALUES ($1::uuid, $2::int, $3, $4::numeric, $5, $6::numeric)`,
    [sectionId, sortOrder, it.description, it.quantity, it.unit, it.unitCost]
  );
}

async function deleteAllSections(client, bomId) {
  await client.query(
    `DELETE FROM bomitems WHERE sectionid IN (SELECT sectionid FROM bomsections WHERE bomid = $1::uuid)`,
    [bomId]
  );
  await client.query(`DELETE FROM bomsections WHERE bomid = $1::uuid`, [bomId]);
}

// The escalation rate a new BOM starts with: system_settings
// 'bom_escalation_rate_default' (migration 038), 0.05 when unset or invalid.
async function defaultEscalationRate(client) {
  const r = await client.query(
    "SELECT settingvalue FROM system_settings WHERE settingkey = 'bom_escalation_rate_default'"
  );
  const v = Number(r.rows[0]?.settingvalue);
  return Number.isFinite(v) && v >= 0 && v <= 0.1 ? v : 0.05;
}

// Creates the BOM row if the project has none. Returns the locked row.
async function ensureDraftBom(client, project, userId, { sourceFileName, statedTotal, replaceSource = false }) {
  let bom = await loadBomRow(client, project.projectid, { lock: true });
  if (!bom) {
    // A new BOM starts with the default escalation allowance (adviser item 6).
    await client.query(
      `INSERT INTO boms (projectid, sourcefilename, statedtotal, createdby, updatedby, escalationrate)
       VALUES ($1::uuid, $2, $3::numeric, $4::uuid, $4::uuid, $5::numeric)`,
      [project.projectid, sourceFileName ?? null, statedTotal ?? null, userId, await defaultEscalationRate(client)]
    );
    bom = await loadBomRow(client, project.projectid, { lock: true });
  } else if (bom.status === "Approved") {
    throw httpError(409, "The BOM is approved and locked. Reopen it for revision first.");
  } else if (replaceSource) {
    await client.query(
      `UPDATE boms SET sourcefilename = $2, statedtotal = $3::numeric WHERE bomid = $1::uuid`,
      [bom.bomid, sourceFileName ?? null, statedTotal ?? null]
    );
  }
  return bom;
}

async function touch(client, bomId, userId) {
  await client.query(`UPDATE boms SET updatedby = $2::uuid, updatedat = NOW() WHERE bomid = $1::uuid`, [bomId, userId]);
}

router.get("/", requireRole(GM, PM), async (req, res) => {
  try {
    const project = await loadProject(query, req.params.projectId);
    assertCanView(project, req.user);
    const payload = await buildResponse(query, project);
    // The GM prepares the BOM and the client agrees to it first; the owning PM
    // sees it once it is approved (and not while it is reopened for a revision).
    if (req.user.role === PM && payload.bom && payload.bom.status !== "Approved") {
      const { bom: _hidden, ...base } = payload;
      return res.json({ ...base, bom: null, bomPending: true });
    }
    res.json(payload);
  } catch (err) {
    sendError(res, err);
  }
});

// POST /import: multipart field "file". Parses the company BOM layout and
// replaces the whole Draft. The header block and the signatures are skipped.
router.post("/import", requireRole(GM), (req, res, next) => {
  upload.single("file")(req, res, (err) => (err ? sendError(res, err) : next()));
}, async (req, res) => {
  try {
    if (!req.file) throw httpError(400, 'Attach the BOM file in the "file" field');
    const buf = req.file.buffer;
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
      throw httpError(400, "The file is not a valid .xlsx workbook.");
    }
    const parsed = await parseBomWorkbook(buf);
    const fileName = String(req.file.originalname).replace(/[^\w.\- ()]/g, "_").slice(0, 255);

    const payload = await withTransaction(async (client) => {
      const project = await loadProject(client, req.params.projectId, { lock: true });
      assertProjectEditable(project);
      const bom = await ensureDraftBom(client, project, req.user.id, {
        sourceFileName: fileName,
        statedTotal: parsed.statedTotal,
        replaceSource: true,
      });
      const before = await loadSections(client, bom.bomid);
      await deleteAllSections(client, bom.bomid);
      for (const [si, s] of parsed.sections.entries()) {
        const sectionId = await insertSection(client, bom.bomid, s, si + 1);
        for (const [ii, it] of s.items.entries()) await insertItem(client, sectionId, it, ii + 1);
      }
      // Audit trail: the old and new total and the file, in the same transaction.
      await recordAudit(
        client,
        bomImportEvent(before, parsed.sections, fileName, {
          actor: req.user, projectId: project.projectid, entityId: bom.bomid,
        })
      );
      await touch(client, bom.bomid, req.user.id);
      return buildResponse(client, project);
    });

    res.status(201).json({
      ...payload,
      importReport: {
        fileName,
        sheetName: parsed.sheetName,
        skippedRows: parsed.skippedRows,
        rowWarnings: parsed.rowWarnings,
      },
    });
  } catch (err) {
    sendError(res, err);
  }
});

// PUT /: save the GM's edits to the Draft, or start a BOM by hand.
// Sections and items keep their ids; ones left out are deleted unless a
// Material Request already uses them. Figures "as written in the file" stay.
router.put("/", requireRole(GM), async (req, res) => {
  try {
    const sections = validateBomPayload(req.body);
    const escalation = validateEscalation(req.body); // undefined when not sent

    const payload = await withTransaction(async (client) => {
      const project = await loadProject(client, req.params.projectId, { lock: true });
      assertProjectEditable(project);
      const bom = await ensureDraftBom(client, project, req.user.id, {});
      const existing = await loadSections(client, bom.bomid);

      const existingSections = new Map(existing.map((s) => [s.sectionId, s]));
      const existingItems = new Map();
      existing.forEach((s) => s.items.forEach((it) => existingItems.set(it.bomItemId, it)));

      const keptSections = new Set();
      const keptItems = new Set();
      for (const s of sections) {
        if (s.sectionId && !existingSections.has(s.sectionId)) throw httpError(400, `Unknown section ${s.sectionId}`);
        if (s.sectionId) keptSections.add(s.sectionId);
        for (const it of s.items) {
          if (!it.bomItemId) continue;
          const old = existingItems.get(it.bomItemId);
          if (!old) throw httpError(400, `Unknown BOM item ${it.bomItemId}`);
          if (keptItems.has(it.bomItemId)) throw httpError(400, `BOM item ${it.bomItemId} is listed twice`);
          if (old.inUse && old.unit.trim().toLowerCase() !== it.unit.trim().toLowerCase()) {
            throw httpError(409, `The unit of "${old.description}" can't change: Material Requests already use it.`);
          }
          keptItems.add(it.bomItemId);
        }
      }

      for (const it of existingItems.values()) {
        if (!keptItems.has(it.bomItemId) && it.inUse) {
          throw httpError(409, `"${it.description}" is used by a Material Request and can't be removed.`);
        }
      }

      // Delete removed items first, then removed sections.
      const removedItems = [...existingItems.keys()].filter((id) => !keptItems.has(id));
      if (removedItems.length) {
        await client.query(`DELETE FROM bomitems WHERE bomitemid = ANY($1::uuid[])`, [removedItems]);
      }
      const removedSections = [...existingSections.keys()].filter((id) => !keptSections.has(id));

      for (const [si, s] of sections.entries()) {
        let sectionId = s.sectionId;
        const laborRate = s.laborIncludedInItems ? null : s.laborRate;
        const laborAmount = s.laborIncludedInItems || laborRate !== null ? null : s.laborAmount;
        if (sectionId) {
          await client.query(
            `UPDATE bomsections
                SET name = $2, subheading = $3, sortorder = $4::int, laborrate = $5::numeric,
                    laboramount = $6::numeric, laborincludedinitems = $7::boolean, costcategory = $8
              WHERE sectionid = $1::uuid`,
            [sectionId, s.name, s.subheading, si + 1, laborRate, laborAmount, s.laborIncludedInItems, s.costCategory]
          );
        } else {
          sectionId = await insertSection(client, bom.bomid, { ...s, laborRate, laborAmount }, si + 1);
        }
        for (const [ii, it] of s.items.entries()) {
          if (it.bomItemId) {
            await client.query(
              `UPDATE bomitems
                  SET sectionid = $2::uuid, sortorder = $3::int, description = $4,
                      quantity = $5::numeric, unit = $6, unitcost = $7::numeric
                WHERE bomitemid = $1::uuid`,
              [it.bomItemId, sectionId, ii + 1, it.description, it.quantity, it.unit, it.unitCost]
            );
          } else {
            await insertItem(client, sectionId, it, ii + 1);
          }
        }
      }

      if (removedSections.length) {
        await client.query(`DELETE FROM bomsections WHERE sectionid = ANY($1::uuid[])`, [removedSections]);
      }
      if (escalation) {
        await client.query(
          `UPDATE boms SET escalationrate = COALESCE($2::numeric, escalationrate),
                           escalationnote = CASE WHEN $3::boolean THEN $4 ELSE escalationnote END
            WHERE bomid = $1::uuid`,
          [bom.bomid, escalation.escalationRate ?? null, escalation.escalationNote !== undefined, escalation.escalationNote ?? null]
        );
      }
      // Audit trail: every changed cost, quantity, labour and category, with the value before.
      const auditBase = { actor: req.user, projectId: project.projectid };
      const events = bomChangeEvents(existing, sections, auditBase);
      if (escalation) {
        events.push(
          ...diffFields(
            { escalationRate: bom.escalationrate, escalationNote: bom.escalationnote },
            { escalationRate: escalation.escalationRate, escalationNote: escalation.escalationNote },
            ["escalationRate", "escalationNote"],
            { ...auditBase, action: "bom_escalation_changed", entityType: "Bom", entityId: bom.bomid }
          )
        );
      }
      await recordAudits(client, events);
      await touch(client, bom.bomid, req.user.id);
      return buildResponse(client, project);
    });
    res.json(payload);
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /approve: body { confirmWarnings: true } when there are warnings.
router.patch("/approve", requireRole(GM), async (req, res) => {
  try {
    // Adviser item 5: record when and with whom the client agreed (the agreement
    // itself happens outside the system). Checked first so the dialog can show it.
    const agreement = validateClientAgreement(req.body);
    if (agreement.errors.length) {
      throw httpError(400, agreement.errors[0].message, { errors: agreement.errors });
    }
    const { clientAgreedOn, clientAgreedBy, agreementRef } = agreement.value;

    const result = await withTransaction(async (client) => {
      const project = await loadProject(client, req.params.projectId, { lock: true });
      assertProjectEditable(project);
      const bom = await loadBomRow(client, project.projectid, { lock: true });
      if (!bom) throw httpError(404, "This project has no BOM yet");
      if (bom.status === "Approved") throw httpError(409, "The BOM is already approved");

      const sections = await loadSections(client, bom.bomid);
      const problems = approvalProblems(sections);
      if (problems.length) throw httpError(409, problems.join(" "));

      const warnings = [
        ...warningsFor(bom, sections, project),
        ...(await contractWarnings(client, project, bom, budgetBreakdown(bom, sections).contractPrice)),
      ].filter((w) => w.level === "warning");
      if (warnings.length && req.body?.confirmWarnings !== true) {
        const err = httpError(409, "Check the warnings against the signed BOM, then confirm to approve.");
        err.details = { code: "CONFIRM_WARNINGS", warnings };
        throw err;
      }

      await client.query(
        `UPDATE boms SET status = 'Approved', approvedby = $2::uuid, approvedat = NOW(),
                         clientagreedon = $3::date, clientagreedby = $4, agreementref = $5,
                         updatedby = $2::uuid, updatedat = NOW()
          WHERE bomid = $1::uuid`,
        [bom.bomid, req.user.id, clientAgreedOn, clientAgreedBy, agreementRef]
      );
      // Client: the price given to the client is the BOM total, i.e. the signed
      // TOTAL PROJECT COST. Use the file's stated total when there is one
      // (issue #89: lines the importer can't itemise must not lower the
      // budget); a BOM entered by hand uses the computed total.
      // Adviser item 6: the project's Target Budget adds the escalation
      // allowance on top; the agreed price itself (statedTotal) never changes.
      const budget = budgetBreakdown(bom, sections).targetBudget;
      const previousBudget = n(project.budget);
      if (round2(previousBudget) !== budget) {
        await client.query(`UPDATE projects SET budget = $2::numeric WHERE projectid = $1::uuid`, [
          project.projectid,
          budget,
        ]);
      }
      // Audit trail: who approved, whom the client agreed with, and the budget this set.
      await recordAudit(client, {
        actor: req.user, projectId: project.projectid, action: "bom_approved", entityType: "Bom", entityId: bom.bomid,
        field: "status", oldValue: bom.status, newValue: "Approved",
        details: { clientAgreedOn, clientAgreedBy, agreementRef, total: bomTotals(sections).total, confirmedWarnings: warnings.length > 0 },
      });
      if (round2(previousBudget) !== budget) {
        await recordAudit(client, {
          actor: req.user, projectId: project.projectid, action: "project_budget_changed", entityType: "Project",
          entityId: project.projectid, field: "budget", oldValue: previousBudget, newValue: budget,
          details: { source: "BOM approval" },
        });
      }
      await notifyProject(client, {
        recipientId: project.projectmanagerid,
        type: "BOMApproved",
        projectId: project.projectid,
        message: `The Bill of Materials for "${project.name}" was approved (₱${budget.toLocaleString("en-PH")}).`,
      });
      const fresh = await loadProject(client, project.projectid);
      return { ...(await buildResponse(client, fresh)), previousBudget };
    });
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /reopen: body { reason }. Approved -> Draft so the GM can correct it.
router.patch("/reopen", requireRole(GM), async (req, res) => {
  try {
    const reason = text(req.body?.reason, { field: "reason", label: "The reason", max: 1000, multiline: true });
    if (!reason) throw httpError(400, "A reason is required to reopen the BOM");

    const result = await withTransaction(async (client) => {
      const project = await loadProject(client, req.params.projectId, { lock: true });
      assertProjectEditable(project);
      const bom = await loadBomRow(client, project.projectid, { lock: true });
      if (!bom) throw httpError(404, "This project has no BOM yet");
      if (bom.status !== "Approved") throw httpError(409, "Only an approved BOM can be reopened");

      await client.query(
        `UPDATE boms SET status = 'Draft', reopenedby = $2::uuid, reopenedat = NOW(), revisionnote = $3,
                         clientagreedon = NULL, clientagreedby = NULL, agreementref = NULL,
                         updatedby = $2::uuid, updatedat = NOW()
          WHERE bomid = $1::uuid`,
        [bom.bomid, req.user.id, reason]
      );
      await recordAudit(client, {
        actor: req.user, projectId: project.projectid, action: "bom_reopened", entityType: "Bom", entityId: bom.bomid,
        field: "status", oldValue: "Approved", newValue: "Draft", reason,
        details: { clientAgreedBy: bom.clientagreedby, agreementRef: bom.agreementref },
      });
      await notifyProject(client, {
        recipientId: project.projectmanagerid,
        type: "BOMReopened",
        projectId: project.projectid,
        message: `The Bill of Materials for "${project.name}" was reopened for revision: ${reason}`,
      });
      return buildResponse(client, project);
    });
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /: remove a Draft BOM of a Draft project (e.g. the wrong file was uploaded).
router.delete("/", requireRole(GM), async (req, res) => {
  try {
    await withTransaction(async (client) => {
      const project = await loadProject(client, req.params.projectId, { lock: true });
      if (project.status !== "Draft") throw httpError(409, "Only the BOM of a Draft project can be removed");
      const bom = await loadBomRow(client, project.projectid, { lock: true });
      if (!bom) throw httpError(404, "This project has no BOM");
      if (bom.status === "Approved") throw httpError(409, "Reopen the approved BOM before removing it");
      const removed = await loadSections(client, bom.bomid);
      await recordAudit(client, {
        actor: req.user, projectId: project.projectid, action: "bom_removed", entityType: "Bom", entityId: bom.bomid,
        field: "total", oldValue: bomTotals(removed).total, details: { fileName: bom.sourcefilename },
      });
      await deleteAllSections(client, bom.bomid);
      await client.query(`DELETE FROM boms WHERE bomid = $1::uuid`, [bom.bomid]);
    });
    res.status(204).end();
  } catch (err) {
    sendError(res, err);
  }
});

// GET /items?search=: items of the APPROVED BOM, for Material Requests.
// GM and the owning PM see unit costs; the assigned SM and Purchasers don't.
router.get("/items", requireRole(GM, PM, "Site Manager", "Purchaser"), async (req, res) => {
  try {
    const project = await loadProject(query, req.params.projectId);
    const { role, id } = req.user;
    if (role === PM && project.projectmanagerid !== id) throw httpError(403, "You do not have access to this project");
    if (role === "Site Manager" && project.sitemanagerid !== id) throw httpError(403, "You are not assigned to this project");

    const bom = await loadBomRow(query, project.projectid);
    if (!bom || bom.status !== "Approved") {
      return res.json({ status: bom ? bom.status : null, items: [] });
    }
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const showCost = role === GM || role === PM;
    const result = await query(
      `SELECT i.bomitemid, i.description, i.quantity, i.unit, i.unitcost, s.name AS section
         FROM bomitems i
         JOIN bomsections s ON s.sectionid = i.sectionid
        WHERE s.bomid = $1::uuid
          AND ($2::text = '' OR i.description ILIKE '%' || $2::text || '%' OR s.name ILIKE '%' || $2::text || '%')
        ORDER BY s.sortorder, i.sortorder`,
      [bom.bomid, search.replace(/[%_\\]/g, (c) => `\\${c}`)]
    );
    res.json({
      status: bom.status,
      items: result.rows.map((r) => ({
        bomItemId: r.bomitemid,
        section: r.section,
        description: r.description,
        quantity: n(r.quantity),
        unit: r.unit,
        ...(showCost ? { unitCost: n(r.unitcost) } : {}),
      })),
    });
  } catch (err) {
    sendError(res, err);
  }
});

// The price agreed with the client for a project's BOM: the signed total, or the
// computed BOM total. The contract amount defaults to it (routes/contract.js).
// Returns { price, approved } or null when the project has no BOM. Read only.
async function agreedPrice(target, projectId) {
  const bom = await loadBomRow(target, projectId);
  if (!bom) return null;
  const sections = await loadSections(target, bom.bomid);
  return { price: budgetBreakdown(bom, sections).contractPrice, approved: bom.status === "Approved" };
}

module.exports = router;
module.exports.agreedPrice = agreedPrice;
