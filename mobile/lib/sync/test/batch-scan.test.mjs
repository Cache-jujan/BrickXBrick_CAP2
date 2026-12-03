import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_BATCH, addShot, applyScanStatus, canShoot, doneCount, emptyBatch, inFlightCount,
  isRemovable, markFailed, markQueued, markScanning, markUploading, removeShot, scanIdsToPoll,
} from "../../batch-scan.js";

const shoot = (shots, n) => addShot(shots, { id: `s${n}`, uri: `file:///p${n}.jpg` });
const shootMany = (n) => Array.from({ length: n }).reduce((acc, _, i) => shoot(acc, i + 1), emptyBatch());

test("a new shot starts compressing with no scan yet", () => {
  const [shot] = shoot(emptyBatch(), 1);
  assert.deepEqual(shot, { id: "s1", uri: "file:///p1.jpg", status: "compressing", scanId: null, error: null });
});

test("the batch stops at 10 shots", () => {
  const full = shootMany(MAX_BATCH);
  assert.equal(full.length, 10);
  assert.equal(canShoot(full), false);
  assert.equal(shoot(full, 11), full);
});

test("a failed shot frees a place for another", () => {
  const full = markFailed(shootMany(MAX_BATCH), "s3", "upload");
  assert.equal(canShoot(full), true);
  assert.equal(shoot(full, 11).length, 11);
});

test("the same shot id is not added twice", () => {
  const one = shootMany(1);
  assert.equal(shoot(one, 1), one);
});

test("a shot goes compressing -> uploading -> scanning -> ready", () => {
  let shots = shootMany(1);
  shots = markUploading(shots, "s1", "file:///small.jpg");
  assert.equal(shots[0].status, "uploading");
  assert.equal(shots[0].uri, "file:///small.jpg");
  shots = markScanning(shots, "s1", "scan-1");
  assert.equal(shots[0].status, "scanning");
  assert.deepEqual(scanIdsToPoll(shots), ["scan-1"]);
  shots = applyScanStatus(shots, "scan-1", "Ready");
  assert.equal(shots[0].status, "ready");
  assert.deepEqual(scanIdsToPoll(shots), []);
});

test("a scan the server could not read turns the shot to failed but still counts for Done", () => {
  let shots = markScanning(shootMany(1), "s1", "scan-1");
  shots = applyScanStatus(shots, "scan-1", "Failed");
  assert.equal(shots[0].status, "failed");
  assert.equal(doneCount(shots), 1);
});

test("a shot that failed before upload does not count for Done", () => {
  const shots = markFailed(shootMany(1), "s1", "upload");
  assert.equal(doneCount(shots), 0);
  assert.equal(isRemovable(shots[0]), true);
});

test("a stale 'Scanning' answer, or one for an unknown scan, changes nothing", () => {
  const shots = markScanning(shootMany(1), "s1", "scan-1");
  assert.equal(applyScanStatus(shots, "scan-1", "Scanning"), shots);
  assert.equal(applyScanStatus(shots, "other", "Ready"), shots);
  const ready = applyScanStatus(shots, "scan-1", "Ready");
  assert.equal(applyScanStatus(ready, "scan-1", "Failed"), ready);
});

test("offline shots are queued, counted for Done, and never polled", () => {
  const shots = markQueued(shootMany(5).map((s) => s), "s2", "scan-2");
  assert.equal(shots[1].status, "queued");
  assert.deepEqual(scanIdsToPoll(shots), []);
  assert.equal(doneCount(shots), 1);
});

test("in-flight counts shots still compressing or uploading", () => {
  let shots = shootMany(3);
  shots = markUploading(shots, "s2");
  shots = markScanning(shots, "s3", "scan-3");
  assert.equal(inFlightCount(shots), 2);
});

test("updating an unknown shot returns the same batch", () => {
  const shots = shootMany(1);
  assert.equal(markFailed(shots, "nope"), shots);
  assert.equal(markScanning(shots, "nope", "x"), shots);
});

test("removing a shot drops it from the strip", () => {
  const shots = removeShot(shootMany(3), "s2");
  assert.deepEqual(shots.map((s) => s.id), ["s1", "s3"]);
});

test("five shots all turn to ready", () => {
  let shots = shootMany(5);
  for (let i = 1; i <= 5; i++) shots = markScanning(markUploading(shots, `s${i}`), `s${i}`, `scan-${i}`);
  assert.equal(scanIdsToPoll(shots).length, 5);
  for (let i = 1; i <= 5; i++) shots = applyScanStatus(shots, `scan-${i}`, "Ready");
  assert.equal(shots.every((s) => s.status === "ready"), true);
  assert.equal(doneCount(shots), 5);
});
