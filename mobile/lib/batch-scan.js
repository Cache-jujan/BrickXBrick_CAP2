// "Scan several": the state of one batch of receipts shot in a row with the in-app camera.
// Pure functions, no React and no network, so the rules are testable with node.
//
// A shot moves: compressing -> uploading -> scanning -> ready | failed
//                                        -> queued   (no connection: kept on the phone, scanned on reconnect)
// "failed" is also where a shot lands when compressing or uploading goes wrong (it then has no scanId).

export const MAX_BATCH = 10;

// How often the screen asks the server how the scans are going (ms).
export const POLL_MS = 2500;

/** @typedef {"compressing" | "uploading" | "scanning" | "queued" | "ready" | "failed"} ShotStatus */
/** @typedef {{ id: string, uri: string, status: ShotStatus, scanId: string | null, error: string | null }} Shot */

export const emptyBatch = () => [];

// Room for one more shot? Failed shots don't count: the user may drop them and shoot again.
export const canShoot = (shots) => shots.filter((s) => s.status !== "failed").length < MAX_BATCH;

// Appends a new shot (still being compressed). Past the limit the batch comes back unchanged.
export function addShot(shots, { id, uri }) {
  if (!canShoot(shots) || shots.some((s) => s.id === id)) return shots;
  return [...shots, { id, uri, status: "compressing", scanId: null, error: null }];
}

function patch(shots, id, change) {
  let found = false;
  const next = shots.map((s) => {
    if (s.id !== id) return s;
    found = true;
    return { ...s, ...change };
  });
  return found ? next : shots;
}

/** @param {Shot[]} shots @param {string} id @param {string} [uri] the compressed file, once there is one */
export const markUploading = (shots, id, uri) => patch(shots, id, { status: "uploading", ...(uri ? { uri } : {}) });
// The upload is done: the server has it and is reading it.
export const markScanning = (shots, id, scanId) => patch(shots, id, { status: "scanning", scanId });
// Saved on the phone; it uploads on reconnect.
export const markQueued = (shots, id, scanId) => patch(shots, id, { status: "queued", scanId });
/** @param {Shot[]} shots @param {string} id @param {string | null} [error] */
export const markFailed = (shots, id, error = null) => patch(shots, id, { status: "failed", error });
export const removeShot = (shots, id) => shots.filter((s) => s.id !== id);

// Applies what the server says about one scan ("Scanning" | "Ready" | "Failed") to the matching shot.
// Only a shot that is being read can change: a stale answer never undoes a result.
export function applyScanStatus(shots, scanId, serverStatus) {
  const target = shots.find((s) => s.scanId === scanId && s.status === "scanning");
  if (!target) return shots;
  if (serverStatus === "Ready") return patch(shots, target.id, { status: "ready" });
  if (serverStatus === "Failed") return patch(shots, target.id, { status: "failed", error: "scan_failed" });
  return shots;
}

// The scans the server is still reading.
export const scanIdsToPoll = (shots) => shots.filter((s) => s.status === "scanning" && s.scanId).map((s) => s.scanId);

// Still working: compressing or uploading. Leaving now would lose these.
export const inFlightCount = (shots) => shots.filter((s) => s.status === "compressing" || s.status === "uploading").length;

// What "Done (N)" shows: every shot that reached the server or the phone's queue, whether or not it is read yet.
// A scan the server could not read still counts: it waits in Scanned receipts for typing in by hand.
export const doneCount = (shots) => shots.filter((s) => s.status === "queued" || s.scanId).length;

// The shot can be removed from the strip (the user retakes it).
export const isRemovable = (shot) => shot.status === "failed";
