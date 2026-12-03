import test from "node:test";
import assert from "node:assert/strict";
import { proofFileProblem, formatFileSize, MAX_PROOF_BYTES } from "./paymentProof.js";

const file = (type, size) => ({ type, size });

test("a photo or PDF within the limit is accepted", () => {
  for (const type of ["image/jpeg", "image/png", "image/webp", "application/pdf"]) {
    assert.equal(proofFileProblem(file(type, 500_000)), null);
  }
  assert.equal(proofFileProblem(file("image/jpg", 1000)), null); // some phones say image/jpg
  assert.equal(proofFileProblem(file("image/jpeg", MAX_PROOF_BYTES)), null);
});

test("another type, an empty file, nothing chosen or a file over 10 MB is refused", () => {
  assert.equal(proofFileProblem(file("text/plain", 100)), "type");
  assert.equal(proofFileProblem(file("image/gif", 100)), "type");
  assert.equal(proofFileProblem(file("", 100)), "type");
  assert.equal(proofFileProblem(file("image/png", 0)), "empty");
  assert.equal(proofFileProblem(null), "empty");
  assert.equal(proofFileProblem(file("image/jpeg", MAX_PROOF_BYTES + 1)), "size");
});

test("file sizes read in KB and MB", () => {
  assert.equal(formatFileSize(200), "1 KB");
  assert.equal(formatFileSize(482113), "471 KB");
  assert.equal(formatFileSize(3250000), "3.1 MB");
  assert.equal(formatFileSize(-1), "");
  assert.equal(formatFileSize("x"), "");
});
