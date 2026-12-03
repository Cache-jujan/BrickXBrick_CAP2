import { apiClient } from "./client";

export async function listProgressSubmissions(status = "Pending Review") {
  const { data } = await apiClient.get("/api/tasks/progress-log", {
    params: { status },
  });
  return data;
}

export async function reviewProgressSubmission(logId, decision, reason) {
  const { data } = await apiClient.patch(`/api/tasks/progress-log/${logId}/review`, {
    decision,
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
  });
  return data;
}

// Project Manager: acknowledge many pending submissions at once (max 50). Flagging stays one at a time.
export async function bulkAcknowledgeSubmissions(logIds) {
  const { data } = await apiClient.patch("/api/tasks/progress-log/review-bulk", { logIds });
  return data; // { acknowledged: [ids], skipped: [{ id, reason }] }
}

// General Manager: tasks escalated after 3 flags, each with the last 3 reasons and any pending submission.
export async function listEscalatedReviews() {
  const { data } = await apiClient.get("/api/tasks/progress-log");
  return data;
}
