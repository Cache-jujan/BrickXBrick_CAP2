import { apiClient } from "./client";

// F2 contract and client payments: /api/projects/:projectId/contract
// (see backend/src/routes/contract.js)

// GM or the owning PM. Returns { projectId, projectName, projectStatus, projectBudget,
// agreedPrice, bomApproved, canEdit, canRecordPayments, defaults, prefill,
// contract: null | {...}, payments: [...], summary: null | {...} }.
export async function getContract(projectId) {
  const { data } = await apiClient.get(`/api/projects/${projectId}/contract`);
  return data;
}

// GM. Uploads the contract (.docx) and gets proposed form values back:
// { fileName, fields, flags: [{ field, level, message }], found }. Saves nothing.
export async function extractContractFile(projectId, file) {
  const fd = new FormData();
  fd.append("file", file);
  const { data } = await apiClient.post(`/api/projects/${projectId}/contract/extract`, fd, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data;
}

// GM. Confirms or updates the contract. A 409 with code CONFIRM_DIFFERENCE means the
// contract amount differs from the price agreed on the approved BOM: confirm it and send again.
export async function saveContract(projectId, fields, confirmDifference = false) {
  const { data } = await apiClient.put(`/api/projects/${projectId}/contract`, { ...fields, confirmDifference });
  return data;
}

// GM. Records money received. payment = { kind, amount, receivedOn, referenceNo?, workDonePercent?, note? }
// The reply is the contract payload plus recordedPaymentId (the new payment, for its proof).
export async function recordPayment(projectId, payment) {
  const { data } = await apiClient.post(`/api/projects/${projectId}/contract/payments`, payment);
  return data;
}

// GM. Attaches the proof of a payment (a photo or PDF of the deposit slip or transfer; JPG, PNG, WebP
// or PDF, up to 10 MB) to a recorded payment. Added once: a wrong one means voiding the payment.
// Returns the same payload as getContract. The proof's link comes back signed, as payments[].proofUrl.
export async function uploadPaymentProof(projectId, paymentId, file) {
  const fd = new FormData();
  fd.append("proof", file);
  const { data } = await apiClient.post(`/api/projects/${projectId}/contract/payments/${paymentId}/proof`, fd, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data;
}

// GM. Voids a wrong payment (it stays on record with the reason).
export async function voidPayment(projectId, paymentId, reason) {
  const { data } = await apiClient.patch(`/api/projects/${projectId}/contract/payments/${paymentId}/void`, { reason });
  return data;
}

// GM. Reads a signed contract (.docx) BEFORE the project exists, to fill in the New Project form.
// Returns { fileName, fields, flags, found, proposal, suggested }. Saves nothing.
// proposal = { name, clientName, description, projectType, municipality, province, siteAddress, durationWorkingDays }.
export async function readContractForNewProject(file) {
  const fd = new FormData();
  fd.append("file", file);
  const { data } = await apiClient.post("/api/contract-intake/read", fd, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data;
}

const CONTRACT_KEYS = [
  "contractDate", "contractRef", "ownerName", "contractorName", "contractorRep", "contractorAddress",
  "scope", "siteLocation", "contractAmount", "downPaymentPercent", "retentionPercent",
  "durationWorkingDays", "warrantyMonths",
];

// The values read from the file, as the body for saveContract (blank values are left out).
export function contractBodyFromReading(reading) {
  const body = {};
  for (const key of CONTRACT_KEYS) {
    const value = reading?.fields?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") body[key] = value;
  }
  if (reading?.fileName) body.sourceFileName = reading.fileName;
  return body;
}
