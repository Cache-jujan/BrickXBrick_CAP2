// tasks.js (F3): task listing. F5: task progress submission (two-phase:
// SM submits -> Pending Review -> PM Acknowledges or Flags).
const express = require("express");
const multer = require("multer");
const { query, withTransaction } = require("../lib/db");
const { requireAuth } = require("../middleware/auth");
const { requireRole } = require("../middleware/requireRole");
const { recalcMilestoneProgress } = require("../lib/milestoneProgress");
const { uploadBuffer, putObject } = require("../lib/r2");
const { inspectUpload } = require("../lib/fileSafety");
const { isUUID } = require("../lib/uuid");
const { LIMITS, text } = require("../lib/inputRules");
const {
    MAX_DOCUMENT_BYTES,
    MAX_DOCUMENTS_PER_TASK,
    ALLOWED_DOCUMENT_TYPES,
    validateDocumentFile,
    sanitizeFileName,
    sha256Hex,
    buildStorageKey,
    documentUrl,
} = require("../lib/taskDocuments");
const { submitTaskProgress, getTaskForUser, hasPendingReview, awaitingReview } = require("../lib/taskProgress");
const { assertProjectNotOnHold, assertProjectNotTerminated } = require("../lib/projectHold");
const { reviewSubmission, bulkAcknowledge } = require("../lib/taskReview");

const router = express.Router();
router.use(requireAuth);

// GET /assigned: tasks assigned to the calling Site Manager.
// D-14: previously task columns only, an SM with tasks on several projects
// couldn't tell them apart. Now joins milestone/project names.
// D-04: previously only surfaced a photo URL for a still-Pending submission
// a Flagged submission was invisible here, so the SM never knew to
// resubmit. Now surfaces the latest submission's status/reason regardless
// of outcome (Pending Review, Flagged, Acknowledged, or Superseded).
router.get("/assigned", requireRole("Site Manager"), async (req, res, next) => {
    try {
        const result = await query(
            `SELECT t.*,
                    m.name AS milestonename,
                    m.dueDate AS milestoneduedate,
                    p.projectId AS projectid,
                    p.name AS projectname,
                    p.status AS projectstatus,
                    p.startDate AS projectstartdate,
                    p.endDate AS projectenddate,
                    pending.photoevidenceurl AS pendingphotoevidenceurl,
                    pending.createdat AS pendingsubmittedat,
                    pending.note AS pendingnote,
                    latest.reviewstatus AS latestreviewstatus,
                    latest.reviewreason AS latestreviewreason
               FROM tasks t
               JOIN milestones m ON m.milestoneId = t.milestoneId
               JOIN projects p ON p.projectId = m.projectId
               LEFT JOIN LATERAL (
                    SELECT photoevidenceurl, createdat, note
                      FROM task_progress_log
                     WHERE taskid = t.taskid AND reviewstatus = 'Pending Review'
                     ORDER BY createdat DESC
                     LIMIT 1
               ) pending ON TRUE
               LEFT JOIN LATERAL (
                    SELECT reviewstatus, reviewreason
                      FROM task_progress_log
                     WHERE taskid = t.taskid
                     ORDER BY createdat DESC
                     LIMIT 1
               ) latest ON TRUE
              WHERE t.assignedTo = $1
                -- Construction tasks stay hidden until every Pre-construction task is done.
                AND NOT (m.phase = 'Construction' AND EXISTS (
                       SELECT 1 FROM tasks pt
                         JOIN milestones pm ON pm.milestoneId = pt.milestoneId
                        WHERE pm.projectId = m.projectId
                          AND pm.phase = 'Planning'
                          AND pt.status <> 'Completed'))
              ORDER BY t.dueDate ASC`,
            [req.user.id]
        );
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

// F5: task progress submission

const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png"];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PHOTO_BYTES },
});

// Same four checks, same messages, for every route that accepts a task photo.
async function assertEvidencePhoto(file) {
    const fail = (message) => {
        const err = new Error(message);
        err.status = 400;
        throw err;
    };
    if (!file) fail("photo is required to submit task completion");
    if (!ALLOWED_PHOTO_TYPES.includes(file.mimetype)) fail("photo must be JPEG or PNG");
    // Check the real structure and keep only the cleaned copy: nothing hidden behind the picture is stored.
    const safe = await inspectUpload(file.buffer, file.mimetype, ALLOWED_PHOTO_TYPES);
    file.buffer = safe.buffer;
    file.mimetype = safe.mimetype;
}

// POST /:id/photo, F10: store ONE task photo and return its URL, nothing else.
// An offline-queued submission cannot carry the image inside the JSON sync
// batch, so on reconnect the phone uploads the photo here first, then sends the
// URL through POST /api/sync. Same storage (R2, tasks/<id>/) and the same
// photo checks as POST /:id/progress, which sends its photo in one request.
//
// Request: multipart/form-data, field "photo" (JPEG/PNG, <=10MB)
// Response 201: { photoUrl }
router.post("/:id/photo", requireRole("Site Manager"), upload.single("photo"), async (req, res, next) => {
    try {
        await assertEvidencePhoto(req.file);

        const task = await getTaskForUser(req.user, req.params.id);
        await assertProjectNotTerminated(query, { milestoneId: task.milestoneid });
        if (task.status === "Completed") {
            const err = new Error("This task is already completed and cannot be resubmitted");
            err.status = 409;
            throw err;
        }
        // One submission waits for review at a time: don't store a photo that
        // could never be submitted.
        if (await hasPendingReview(req.params.id)) throw awaitingReview();

        const photoUrl = await uploadBuffer(req.file.buffer, {
            contentType: req.file.mimetype,
            keyPrefix: `tasks/${req.params.id}`,
        });
        res.status(201).json({ photoUrl });
    } catch (err) {
        next(err);
    }
});

// POST /:id/progress, Site Manager assigned to the task marks it done.
// Tasks are binary (WBS leaf items) -- no percentage in the payload. Photo
// is required; the task row is NOT touched here, only on PM Acknowledge.
//
// Request: multipart/form-data
//   clientSubmissionId  UUID, required, idempotency key, see migration
//                        010 comment. Generated on-device; F10 must carry
//                        the SAME value through a queued-then-replayed
//                        sync, or this dedup does nothing for them.
//   note                string, optional, context on THIS submission
//                        only (e.g. "photo's dark, couldn't retake
//                        on-site"). NOT the issue-reporting mechanism:
//                        that's a separate POST /api/tickets with
//                        ticketType: "Report", decoupled from this route.
//   photo               file, required, JPEG/PNG, <=10MB
router.post("/:id/progress", requireRole("Site Manager"), upload.single("photo"), async (req, res, next) => {
    try {
        const { clientSubmissionId } = req.body;
        const note = text(req.body.note, { field: "note", label: "Note", max: LIMITS.note, multiline: true });

        if (!clientSubmissionId) {
            const err = new Error("clientSubmissionId is required (idempotency key for offline replay)");
            err.status = 400;
            throw err;
        }
        await assertEvidencePhoto(req.file);

        // Task, ownership, idempotency and Completed checks, the R2 upload and
        // the Pending Review insert all live in lib/taskProgress.js, which the
        // F10 offline sync calls too.
        const { log, replayed } = await submitTaskProgress({
            user: req.user,
            taskId: req.params.id,
            clientSubmissionId,
            note,
            // A project on hold takes no new progress (checked before the photo is stored).
            beforeWrite: async (task) => {
                await assertProjectNotTerminated(query, { milestoneId: task.milestoneid });
                await assertProjectNotOnHold(query, task.milestoneid);
            },
            uploadPhoto: () =>
                uploadBuffer(req.file.buffer, {
                    contentType: req.file.mimetype,
                    keyPrefix: `tasks/${req.params.id}`,
                }),
        });

        res.status(replayed ? 200 : 201).json(log);
    } catch (err) {
        next(err);
    }
});

// GET /progress-log: PM's review queue, scoped to projects they manage.
// ?status= filters reviewStatus, defaults to Pending Review.
router.get("/progress-log", requireRole("Project Manager", "General Manager"), async (req, res, next) => {
    try {
        if (req.user.role === "General Manager") {
            // The GM sees only tasks escalated after 3 flags: the pending submission (if the
            // Site Manager has resubmitted) and the last three flag reasons.
            const escalated = await query(
                `SELECT t.taskId, t.taskName, t.milestoneId, m.name AS milestoneName, p.name AS projectName,
                        t.reviewEscalatedAt,
                        pl.logId, pl.photoEvidenceURL, pl.note, pl.createdAt, u.name AS submittedByName,
                        COALESCE((SELECT json_agg(r.reason ORDER BY r.at DESC)
                                    FROM (SELECT f.reviewReason AS reason, f.reviewedAt AS at
                                            FROM task_progress_log f
                                           WHERE f.taskId = t.taskId AND f.reviewStatus = 'Flagged'
                                           ORDER BY f.reviewedAt DESC LIMIT 3) r), '[]'::json) AS flagReasons
                   FROM tasks t
                   JOIN milestones m ON m.milestoneId = t.milestoneId
                   JOIN projects p ON p.projectId = m.projectId
                   LEFT JOIN task_progress_log pl ON pl.taskId = t.taskId AND pl.reviewStatus = 'Pending Review'
                   LEFT JOIN users u ON u.userId = pl.submittedBy
                  WHERE t.reviewEscalatedAt IS NOT NULL AND p.status <> 'Cancelled'
                  ORDER BY t.reviewEscalatedAt ASC`
            );
            return res.json(escalated.rows);
        }
        const status = req.query.status || "Pending Review";
        // D-13: previously selected only t.milestoneId, the review card
        // showed a raw UUID with no project, so the PM couldn't tell which
        // project/milestone a submission belonged to without a lookup.
        const result = await query(
            `SELECT l.*, t.taskName, t.milestoneId, t.reviewEscalatedAt, m.name AS milestoneName, p.name AS projectName
               FROM task_progress_log l
               JOIN tasks t ON t.taskId = l.taskId
               JOIN milestones m ON m.milestoneId = t.milestoneId
               JOIN projects p ON p.projectId = m.projectId
              WHERE p.projectManagerId = $1 AND l.reviewStatus = $2 AND p.status <> 'Cancelled'
              ORDER BY l.createdAt ASC`,
            [req.user.id, status]
        );
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

// PATCH /progress-log/review-bulk, PM only. body { logIds: [...] } (max 50).
// Acknowledge only: flagging needs a reason, so it stays one at a time. One transaction
// per item, so a submission that can't be accepted (already reviewed, someone else's
// project) is skipped and listed, and the rest still go through.
router.patch("/progress-log/review-bulk", requireRole("Project Manager"), async (req, res, next) => {
    try {
        const result = await bulkAcknowledge(withTransaction, {
            logIds: req.body && req.body.logIds,
            actor: { id: req.user.id, role: req.user.role },
        });
        res.json(result);
    } catch (err) {
        next(err);
    }
});

// PATCH /progress-log/:logId/review. The owning PM reviews; the GM reviews only a task
// escalated after 3 flags (see lib/taskReview.js for the rules).
// decision: "Acknowledge" -> task flips to Completed, milestone recalcs.
//           "Flag" (requires reason) -> task untouched, SM must resubmit.
router.patch("/progress-log/:logId/review", requireRole("Project Manager", "General Manager"), async (req, res, next) => {
    try {
        const result = await withTransaction((client) =>
            reviewSubmission(client, {
                logId: req.params.logId,
                decision: req.body.decision,
                reason: req.body.reason,
                actor: { id: req.user.id, role: req.user.role },
            })
        );
        res.json(result);
    } catch (err) {
        next(err);
    }
});

// GET /:id/progress-history: every submission for a task, newest first, with the verdict,
// reason and reviewer. The assigned Site Manager, the owning PM and any GM may read it.
router.get("/:id/progress-history", requireRole("Site Manager", "Project Manager", "General Manager"), async (req, res, next) => {
    try {
        if (!isUUID(req.params.id)) return res.status(404).json({ error: "Task not found" });
        const found = await query(
            `SELECT t.assignedTo, p.projectManagerId
               FROM tasks t
               JOIN milestones m ON m.milestoneId = t.milestoneId
               JOIN projects p ON p.projectId = m.projectId
              WHERE t.taskId = $1`,
            [req.params.id]
        );
        if (found.rowCount === 0) return res.status(404).json({ error: "Task not found" });
        const { assignedto, projectmanagerid } = found.rows[0];
        const allowed =
            req.user.role === "General Manager" ||
            (req.user.role === "Project Manager" && projectmanagerid === req.user.id) ||
            (req.user.role === "Site Manager" && assignedto === req.user.id);
        if (!allowed) return res.status(403).json({ error: "You may not see this task's history" });

        const history = await query(
            `SELECT l.logId, l.photoEvidenceURL, l.note, l.reviewStatus, l.reviewReason,
                    l.reviewedAt, l.createdAt, ru.name AS reviewedByName
               FROM task_progress_log l
               LEFT JOIN users ru ON ru.userId = l.reviewedBy
              WHERE l.taskId = $1
              ORDER BY l.createdAt DESC`,
            [req.params.id]
        );
        res.json(history.rows);
    } catch (err) {
        next(err);
    }
});

// #5: Planning-phase task completion

// task + its milestone's phase/project, for the PM-ownership + phase check.
async function getTaskForCompletion(taskId) {
    const result = await query(
        `SELECT t.*, m.phase AS milestonephase, m.milestoneId AS taskmilestoneid,
                p.projectManagerId
           FROM tasks t
           JOIN milestones m ON m.milestoneId = t.milestoneId
           JOIN projects p ON p.projectId = m.projectId
          WHERE t.taskId = $1`,
        [taskId]
    );
    if (result.rowCount === 0) {
        const err = new Error(`Task ${taskId} not found`);
        err.status = 404;
        throw err;
    }
    return result.rows[0];
}

// PATCH /:id/complete, PM marks a Planning-phase task done. There's no SM
// photo-submission/review flow for Planning work (#5), it's "Handled by:
// GM/PM" and only the owning PM can close it out, with at least one attached
// document as evidence (and optionally a note, which the web no longer sends).
// Construction tasks keep going through POST /:id/progress + the PM
// Acknowledge/Flag review above; this route refuses them.
router.patch("/:id/complete", requireRole("Project Manager", "General Manager"), async (req, res, next) => {
    try {
        const note = text(req.body.note, { field: "note", label: "Note", max: LIMITS.note, multiline: true });

        const task = await getTaskForCompletion(req.params.id);

        if (req.user.role !== "General Manager" && task.projectmanagerid !== req.user.id) {
            const err = new Error("You may only complete tasks on a project you are the Project Manager for");
            err.status = 403;
            throw err;
        }
        await assertProjectNotTerminated(query, { taskId: req.params.id });
        if (task.milestonephase !== "Planning") {
            const err = new Error("Only a Planning-phase task can be completed this way — Construction tasks are completed by acknowledging the Site Manager's photo submission");
            err.status = 409;
            throw err;
        }
        if (task.status === "Completed") {
            const err = new Error("This task is already completed");
            err.status = 409;
            throw err;
        }

        const updated = await withTransaction(async (client) => {
            // A Planning task is closed on evidence: at least one attached, non-deleted document.
            const docs = await client.query(
                "SELECT COUNT(*)::int AS n FROM task_documents WHERE taskId = $1 AND deletedAt IS NULL",
                [req.params.id]
            );
            if (docs.rows[0].n === 0) {
                const err = new Error("Attach at least one document or photo as evidence before marking this task done.");
                err.status = 409;
                throw err;
            }
            const taskUpdate = await client.query(
                `UPDATE tasks
                    SET status = 'Completed'::varchar,
                        completionPercentage = 100,
                        completedBy = $1,
                        completedAt = NOW(),
                        completionNote = $2
                  WHERE taskId = $3
                  RETURNING *`,
                [req.user.id, note || null, req.params.id]
            );
            await recalcMilestoneProgress(client, task.taskmilestoneid);
            return taskUpdate.rows[0];
        });

        res.json(updated);
    } catch (err) {
        next(err);
    }
});

// PATCH /:id/instruction, the PM sets or clears the instruction shown in a Planning task's
// documents dialog ("Attach the barangay clearance here"). Owning PM only: the GM can read
// documents but not edit the task. A completed task is locked.
const MAX_INSTRUCTION = 500;
router.patch("/:id/instruction", requireRole("Project Manager", "General Manager"), async (req, res, next) => {
    try {
        const task = await getPlanningTaskContext(req.params.id);
        if (req.user.role !== "General Manager" && task.projectmanagerid !== req.user.id) {
            const err = new Error("You may only edit tasks on a project you are the Project Manager for");
            err.status = 403;
            throw err;
        }
        await assertProjectNotTerminated(query, { taskId: req.params.id });
        if (task.milestonephase !== "Planning") {
            const err = new Error("Only a Planning-phase task has an attach instruction");
            err.status = 409;
            throw err;
        }
        if (task.status === "Completed") {
            const err = new Error("This task is already completed");
            err.status = 409;
            throw err;
        }
        const raw = req.body ? req.body.attachmentInstruction : null;
        if (raw !== null && raw !== undefined && typeof raw !== "string") {
            const err = new Error("attachmentInstruction must be text or null");
            err.status = 400;
            throw err;
        }
        const value = typeof raw === "string" ? raw.trim() : "";
        if (value.length > MAX_INSTRUCTION) {
            const err = new Error(`The instruction must be ${MAX_INSTRUCTION} characters or fewer`);
            err.status = 400;
            throw err;
        }
        const result = await query(
            "UPDATE tasks SET attachmentInstruction = $1 WHERE taskId = $2 RETURNING *",
            [value || null, req.params.id]
        );
        res.json(result.rows[0]);
    } catch (err) {
        next(err);
    }
});

// Planning-task documents
//
// A Planning task is "Handled by GM/PM" and has no photo flow, so the only way
// to show real work was a note. These routes let the GM (any project) or the
// owning PM attach PDF/JPEG/PNG files to a Planning task: a title, a permit, a
// soil report, approved plans. Files live in R2; task_documents holds the
// metadata (migration 042). Completion rules are unchanged: still PM-only.

const documentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
});

// Own multer wrapper so a too-big file says "file", not "photo" (the handler
// at the bottom of this file is worded for task photos).
function receiveDocument(req, res, next) {
    documentUpload.single("file")(req, res, (err) => {
        if (!err) return next();
        if (err instanceof multer.MulterError) {
            const message = err.code === "LIMIT_FILE_SIZE" ? "file must be 10MB or smaller" : err.message;
            return res.status(400).json({ error: message });
        }
        return next(err);
    });
}

async function getPlanningTaskContext(taskId) {
    if (!isUUID(taskId)) {
        const err = new Error(`Task ${taskId} not found`);
        err.status = 404;
        throw err;
    }
    const result = await query(
        `SELECT t.taskId, t.taskName, t.status,
                m.phase AS milestonephase,
                p.projectManagerId, p.status AS projectstatus
           FROM tasks t
           JOIN milestones m ON m.milestoneId = t.milestoneId
           JOIN projects p ON p.projectId = m.projectId
          WHERE t.taskId = $1`,
        [taskId]
    );
    if (result.rowCount === 0) {
        const err = new Error(`Task ${taskId} not found`);
        err.status = 404;
        throw err;
    }
    return result.rows[0];
}

// GM: any project. PM: only the project they manage.
function assertDocumentAccess(task, user) {
    if (user.role === "General Manager") return;
    if (user.role === "Project Manager" && task.projectmanagerid === user.id) return;
    const err = new Error("You do not have access to this task's documents");
    err.status = 403;
    throw err;
}

function assertPlanningTask(task) {
    if (task.milestonephase !== "Planning") {
        const err = new Error("Documents can only be attached to Planning-phase tasks");
        err.status = 409;
        throw err;
    }
}

// Adding or removing is only allowed while the task is open on a live
// project. Reading is always allowed.
function assertDocumentsEditable(task) {
    if (!["Draft", "Active"].includes(task.projectstatus)) {
        const err = new Error(`This project is ${task.projectstatus} — its documents can no longer be changed`);
        err.status = 409;
        throw err;
    }
    if (task.status === "Completed") {
        const err = new Error("This task is already completed — its documents are locked");
        err.status = 409;
        throw err;
    }
}

const DOCUMENT_COLUMNS = `d.documentId   AS "documentID",
                    d.taskId       AS "taskID",
                    d.fileName     AS "fileName",
                    d.contentType  AS "contentType",
                    d.sizeBytes    AS "sizeBytes",
                    d.uploadedAt   AS "uploadedAt",
                    d.uploadedBy   AS "uploadedBy",
                    u.name         AS "uploadedByName"`;

// GET /:id/documents, the task's live documents, oldest first.
router.get("/:id/documents", requireRole("General Manager", "Project Manager"), async (req, res, next) => {
    try {
        const task = await getPlanningTaskContext(req.params.id);
        assertDocumentAccess(task, req.user);
        assertPlanningTask(task);

        const result = await query(
            `SELECT ${DOCUMENT_COLUMNS}
               FROM task_documents d
               LEFT JOIN users u ON u.userId = d.uploadedBy
              WHERE d.taskId = $1 AND d.deletedAt IS NULL
              ORDER BY d.uploadedAt ASC, d.documentId ASC`,
            [req.params.id]
        );
        res.json(result.rows);
    } catch (err) {
        next(err);
    }
});

// POST /:id/documents, attach one file (form field "file").
router.post("/:id/documents", requireRole("General Manager", "Project Manager"), receiveDocument, async (req, res, next) => {
    try {
        const task = await getPlanningTaskContext(req.params.id);
        assertDocumentAccess(task, req.user);
        assertPlanningTask(task);
        assertDocumentsEditable(task);

        validateDocumentFile(req.file);
        // Real structure check; PDFs with scripts or embedded files are refused, images lose anything hidden in them.
        const safe = await inspectUpload(req.file.buffer, req.file.mimetype, ALLOWED_DOCUMENT_TYPES);
        req.file.buffer = safe.buffer;
        const { mimetype: contentType, ext } = safe;

        const count = await query(
            "SELECT COUNT(*) AS n FROM task_documents WHERE taskId = $1 AND deletedAt IS NULL",
            [req.params.id]
        );
        if (Number(count.rows[0].n) >= MAX_DOCUMENTS_PER_TASK) {
            const err = new Error(`A task can hold at most ${MAX_DOCUMENTS_PER_TASK} documents — remove one first`);
            err.status = 409;
            throw err;
        }

        const storageKey = buildStorageKey(req.params.id, ext);
        await putObject(storageKey, req.file.buffer, contentType);

        const inserted = await query(
            `INSERT INTO task_documents (taskId, uploadedBy, fileName, contentType, sizeBytes, sha256, storageKey)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING documentId AS "documentID", taskId AS "taskID", fileName AS "fileName",
                       contentType AS "contentType", sizeBytes AS "sizeBytes",
                       uploadedAt AS "uploadedAt", uploadedBy AS "uploadedBy"`,
            [
                req.params.id,
                req.user.id,
                sanitizeFileName(req.file.originalname, ext),
                contentType,
                req.file.buffer.length,
                sha256Hex(req.file.buffer),
                storageKey,
            ]
        );
        res.status(201).json({ ...inserted.rows[0], uploadedByName: req.user.name });
    } catch (err) {
        next(err);
    }
});

// GET /:id/documents/:docId/download, { url, fileName }. The client opens
// the url. Returned from an authenticated call so that making the bucket
// private later only changes documentUrl() in lib/taskDocuments.js.
router.get("/:id/documents/:docId/download", requireRole("General Manager", "Project Manager"), async (req, res, next) => {
    try {
        const task = await getPlanningTaskContext(req.params.id);
        assertDocumentAccess(task, req.user);
        assertPlanningTask(task);

        const notFound = () => {
            const err = new Error("Document not found");
            err.status = 404;
            return err;
        };
        if (!isUUID(req.params.docId)) throw notFound();

        const result = await query(
            `SELECT fileName, storageKey
               FROM task_documents
              WHERE documentId = $1 AND taskId = $2 AND deletedAt IS NULL`,
            [req.params.docId, req.params.id]
        );
        if (result.rowCount === 0) throw notFound();

        const row = result.rows[0];
        res.json({ url: await documentUrl(row.storagekey), fileName: row.filename });
    } catch (err) {
        next(err);
    }
});

// DELETE /:id/documents/:docId, soft delete (the row stays, marked deleted).
router.delete("/:id/documents/:docId", requireRole("General Manager", "Project Manager"), async (req, res, next) => {
    try {
        const task = await getPlanningTaskContext(req.params.id);
        assertDocumentAccess(task, req.user);
        assertPlanningTask(task);
        assertDocumentsEditable(task);

        const notFound = () => {
            const err = new Error("Document not found");
            err.status = 404;
            return err;
        };
        if (!isUUID(req.params.docId)) throw notFound();

        const result = await query(
            `UPDATE task_documents
                SET deletedAt = NOW(), deletedBy = $3
              WHERE documentId = $1 AND taskId = $2 AND deletedAt IS NULL
              RETURNING documentId`,
            [req.params.docId, req.params.id, req.user.id]
        );
        if (result.rowCount === 0) throw notFound();

        res.status(204).end();
    } catch (err) {
        next(err);
    }
});

// multer errors (e.g. file too large) are raised via next(err) before ever
// reaching the handler above, so they need their own handler here.
router.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        const message = err.code === "LIMIT_FILE_SIZE" ? "photo must be 10MB or smaller" : err.message;
        return res.status(400).json({ error: message });
    }
    next(err);
});

module.exports = router;