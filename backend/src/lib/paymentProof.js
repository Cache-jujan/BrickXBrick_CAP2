// paymentProof.js: the photo or PDF that proves a client payment (migration 073).
//
// Stored in the private R2 bucket under payment-proofs/<uuid>.<ext>. The object name is a
// random UUID, never the uploaded file name. What goes into clientPayments.proofUrl is the
// stored <R2_PUBLIC_BASE_URL>/<key> form; the API signs it on the way out (middleware/r2Urls.js).
//
//   checkProofFile(file)           throws a 400 unless the file is a real JPEG, PNG, WebP or PDF
//   storePaymentProof(buf, mime)   validate again, write to R2, return the stored URL
//   deletePaymentProof(url)        remove one of our proofs (cleanup; never throws)

const crypto = require("crypto");
const r2 = require("./r2");
const { hasValidReceiptSignature } = require("./photoValidation");

const KEY_PREFIX = "payment-proofs";

// The one size limit for a proof. The page checks the same number before uploading
// (frontend/src/pages/Projects/ContractPage.jsx); keep them in step.
const MAX_PROOF_BYTES = 10 * 1024 * 1024;

const EXTENSION_BY_MIME = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

// Phones and some browsers say image/jpg, which is not a real MIME type.
const normalizeMime = (mime) => (String(mime || "").toLowerCase() === "image/jpg" ? "image/jpeg" : String(mime || "").toLowerCase());

const PROOF_KEY_RE = /^payment-proofs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|pdf)$/i;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function isAllowedProofMime(mime) {
  return Object.prototype.hasOwnProperty.call(EXTENSION_BY_MIME, normalizeMime(mime));
}

/** Throws a 400 unless `file` ({ buffer, mimetype }) is a non-empty JPEG, PNG, WebP or PDF whose bytes match its type. */
function checkProofFile(file) {
  if (!file || !file.buffer || file.buffer.length === 0) throw badRequest("The file is empty. Choose the photo or PDF again.");
  const mime = normalizeMime(file.mimetype);
  if (!isAllowedProofMime(mime)) throw badRequest("Upload the proof as a JPG, PNG, WebP or PDF file.");
  if (file.buffer.length > MAX_PROOF_BYTES) throw badRequest("The file is larger than 10 MB.");
  // The declared type is only a claim: a text, HTML or zip file renamed to .jpg fails here.
  if (!hasValidReceiptSignature(file.buffer, mime)) {
    throw badRequest("The file contents don't match its type. Upload a real JPG, PNG, WebP or PDF.");
  }
  return mime;
}

/** Validate and write the file to R2; returns the URL to store in clientPayments.proofUrl. */
async function storePaymentProof(buffer, mimeType) {
  const mime = checkProofFile({ buffer, mimetype: mimeType });
  const key = `${KEY_PREFIX}/${crypto.randomUUID()}.${EXTENSION_BY_MIME[mime]}`;
  return r2.putObject(key, buffer, mime);
}

/** Delete a stored proof (one this module wrote). Never throws: it is cleanup after a failed save. */
async function deletePaymentProof(url) {
  const key = r2.keyFromPublicUrl(url);
  try {
    if (key && PROOF_KEY_RE.test(key)) await r2.deleteObject(key);
  } catch (err) {
    console.error(`[r2] orphan payment proof may remain in bucket: key=${key} reason=${err.message}`);
  }
}

module.exports = { MAX_PROOF_BYTES, KEY_PREFIX, isAllowedProofMime, checkProofFile, storePaymentProof, deletePaymentProof, normalizeMime };
