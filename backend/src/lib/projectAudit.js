// projectAudit.js: what goes into the audit trail when a project's details or status change.
//
//   projectChangeEvents({ existing, next, actor, names })   one event per detail that really changed
//   statusChangeEvent({ existing, to, actor, reason, details })
//   managerChangeEvent({ project, role, oldId, newId, actor, names })
//
// Pure functions (no database): the routes pass the rows and the names they already looked up and
// write the events with recordAudits() inside the same transaction as the change.

const { diffFields, sameValue } = require("./audit");

// Typed details, compared as they are written (dates as YYYY-MM-DD).
const DETAIL_FIELDS = [
  "name", "description", "clientName", "projectType", "startDate", "constructionStartDate", "endDate",
  "municipality", "province", "siteAddress",
];

/** A DATE read from the database (a JS Date at local midnight) or a typed string, as YYYY-MM-DD. */
function dayOf(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

/**
 * `existing` is the project row as stored (lower-case column names); `next` is what the edit saves
 * (camelCase, as the route builds it). `names` maps a user id to a name, for the Project Manager.
 */
function projectChangeEvents({ existing, next, actor, names = {} }) {
  const base = {
    actor,
    projectId: existing.projectid,
    entityType: "Project",
    entityId: existing.projectid,
    details: { source: "Project details", project: existing.name },
  };
  const before = {
    name: existing.name,
    description: existing.description,
    clientName: existing.clientname,
    projectType: existing.projecttype,
    startDate: dayOf(existing.startdate),
    constructionStartDate: dayOf(existing.constructionstartdate),
    endDate: dayOf(existing.enddate),
    municipality: existing.municipality,
    province: existing.province,
    siteAddress: existing.siteaddress,
  };
  const after = {
    ...next,
    startDate: dayOf(next.startDate),
    constructionStartDate: dayOf(next.constructionStartDate),
    endDate: dayOf(next.endDate),
  };
  const events = diffFields(before, after, DETAIL_FIELDS, { ...base, action: "project_details_changed" });

  if (next.budget !== undefined && Math.abs(Number(next.budget) - Number(existing.budget)) > 0.005) {
    events.push({
      ...base, action: "project_budget_changed", field: "budget",
      oldValue: Number(existing.budget), newValue: Number(next.budget),
    });
  }
  if (next.projectManagerId && !sameValue(next.projectManagerId, existing.projectmanagerid)) {
    events.push({
      ...base, action: "project_details_changed", field: "projectManager",
      oldValue: names[existing.projectmanagerid] || null,
      newValue: names[next.projectManagerId] || null,
    });
  }
  return events;
}

/** A status change (activated, cancelled, put on hold, resumed, completed) with the reason when there is one. */
function statusChangeEvent({ existing, to, actor, reason = null, details = null }) {
  return {
    actor,
    projectId: existing.projectid,
    entityType: "Project",
    entityId: existing.projectid,
    action: "project_status_changed",
    field: "status",
    oldValue: existing.status,
    newValue: to,
    reason,
    details: { project: existing.name, ...(details || {}) },
  };
}

/** The Site Manager (or Project Manager) of a project was replaced or removed. */
function managerChangeEvent({ project, role, oldId, newId, actor, names = {} }) {
  return {
    actor,
    projectId: project.projectid,
    entityType: "Project",
    entityId: project.projectid,
    action: "project_manager_changed",
    field: role === "Site Manager" ? "siteManager" : "projectManager",
    oldValue: oldId ? names[oldId] || null : null,
    newValue: newId ? names[newId] || null : null,
    details: { project: project.name },
  };
}

module.exports = { DETAIL_FIELDS, dayOf, projectChangeEvents, statusChangeEvent, managerChangeEvent };
