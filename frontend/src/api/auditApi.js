import { apiClient } from "./client";

// C6 audit trail (see backend/src/routes/audit.js). Read only.
// params: { entityType (comma list), from, to (YYYY-MM-DD), limit, offset, projectId (all-projects only) }

// GM or the owning PM: one project's history.
export async function getProjectAudit(projectId, params = {}) {
  const { data } = await apiClient.get(`/api/projects/${projectId}/audit`, { params });
  return data; // { total, events: [...] }
}

// GM: every project.
export async function getAllAudit(params = {}) {
  const { data } = await apiClient.get("/api/audit", { params });
  return data;
}
