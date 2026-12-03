// paymentProof.js: the checks the Record a payment dialog makes on a proof file before it is sent.
// The server checks again (backend/src/lib/paymentProof.js); this only saves a round trip and
// says what is wrong in plain words. Keep MAX_PROOF_BYTES in step with the server.

export const MAX_PROOF_BYTES = 10 * 1024 * 1024;
export const PROOF_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
export const PROOF_ACCEPT = PROOF_TYPES.join(",");

/** "empty" | "type" | "size" when the file cannot be used, or null when it can. */
export function proofFileProblem(file) {
  if (!file) return "empty";
  if (!file.size) return "empty";
  const type = String(file.type || "").toLowerCase() === "image/jpg" ? "image/jpeg" : String(file.type || "").toLowerCase();
  if (!PROOF_TYPES.includes(type)) return "type";
  if (file.size > MAX_PROOF_BYTES) return "size";
  return null;
}

/** 482113 -> "471 KB", 3250000 -> "3.1 MB". */
export function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;
}
