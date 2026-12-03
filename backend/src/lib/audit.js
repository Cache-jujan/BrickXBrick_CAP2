// audit.js: the one audit trail (table audit_events, migration 071).
//
//   recordAudit(client, event)       write one row, inside the caller's transaction
//   recordAudits(client, events)     write several, in order
//   diffFields(before, after, fields, base)   one event per field whose value changed
//   actorOf(user)                    { actorId, actorRole } from req.user
//
// Always pass the transaction's `client`: the change and its record are saved together, or neither.
// Values are stored as text. Money and quantities are compared as numbers, so 250 and "250.00"
// are the same value and do not make a false event.

const MAX_TEXT = 2000;

const ISO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The text kept for a value: null stays null, numbers lose float noise, long text is cut. */
function auditValue(value) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : null;
  const s = String(value).trim();
  if (s === "") return null;
  // a numeric string from the database ("250.00") reads the same as the number 250
  if (/^-?\d+(\.\d+)?$/.test(s)) return String(Math.round(Number(s) * 10000) / 10000);
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

function sameValue(a, b) {
  return auditValue(a) === auditValue(b);
}

/** { actorId, actorRole } for the signed-in user (req.user). */
function actorOf(user) {
  return { actorId: user?.id ?? null, actorRole: user?.role ?? null };
}

function cleanId(value) {
  return typeof value === "string" && ISO_UUID.test(value) ? value : null;
}

/**
 * Write one audit row. `event`: { actor: req.user | actorId, actorRole, action, entityType,
 * entityId, projectId, field, oldValue, newValue, reason, details }. action and entityType are required.
 */
async function recordAudit(client, event) {
  if (!client || typeof client.query !== "function") throw new Error("recordAudit needs the transaction client");
  if (!event?.action || !event?.entityType) throw new Error("An audit event needs an action and an entityType");
  const actor = event.actor ? actorOf(event.actor) : { actorId: event.actorId ?? null, actorRole: event.actorRole ?? null };
  const result = await client.query(
    `INSERT INTO audit_events
       (actorId, actorRole, action, entityType, entityId, projectId, field, oldValue, newValue, reason, details)
     VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6::uuid, $7, $8, $9, $10, $11::jsonb)
     RETURNING eventId`,
    [
      cleanId(actor.actorId),
      actor.actorRole,
      event.action,
      event.entityType,
      cleanId(event.entityId),
      cleanId(event.projectId),
      event.field ?? null,
      auditValue(event.oldValue),
      auditValue(event.newValue),
      event.reason ? String(event.reason).slice(0, MAX_TEXT) : null,
      event.details ? JSON.stringify(event.details) : null,
    ]
  );
  return result.rows[0]?.eventid ?? null;
}

async function recordAudits(client, events) {
  for (const event of events) {
    // eslint-disable-next-line no-await-in-loop
    await recordAudit(client, event);
  }
}

/**
 * One event per field whose value differs between `before` and `after`.
 * `fields` is a list of property names. `base` is copied onto every event (action, entityType,
 * entityId, projectId, actor, details ...). A field missing from `after` is treated as unchanged.
 */
function diffFields(before, after, fields, base = {}) {
  const events = [];
  for (const field of fields) {
    if (!after || !Object.prototype.hasOwnProperty.call(after, field) || after[field] === undefined) continue;
    const oldValue = before ? before[field] : undefined;
    if (sameValue(oldValue, after[field])) continue;
    events.push({ ...base, field, oldValue: auditValue(oldValue), newValue: auditValue(after[field]) });
  }
  return events;
}

module.exports = { auditValue, sameValue, actorOf, recordAudit, recordAudits, diffFields };
