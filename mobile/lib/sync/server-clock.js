// N1: the phone learns the SERVER's time.
//
// Offline work is stamped with the phone's clock, which a person can turn back
// to make a late check-in look on time. So after every successful answer from
// the server, the phone keeps the server's time (the HTTP Date header) next to
// its own clock at that moment:   app_kv "server_clock" = { serverTimeMs, deviceTimeMs }
//
// Each queued row then stores last_server_seen_at: the newest server time the
// phone had heard when the row was saved. The server compares it with the
// row's capturedAt (backend/src/lib/clockCheck.js). The phone only helps
// earlier; the server decides.
//
// Only a NEWER server time replaces the saved one, so the saved time never goes
// backwards. Nothing here may break a request: every failure is swallowed.

import { kvGet, kvSet, SERVER_CLOCK_KEY } from "@/lib/sync/db";

// The server time in a response's Date header, in ms, or null.
export function serverTimeFromResponse(res) {
  try {
    const header = res && res.headers && typeof res.headers.get === "function" ? res.headers.get("date") : null;
    if (!header) return null;
    const ms = Date.parse(header);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

// { serverTimeMs, deviceTimeMs } or null.
export function readServerClock() {
  try {
    const raw = kvGet(SERVER_CLOCK_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return Number.isFinite(saved?.serverTimeMs) && Number.isFinite(saved?.deviceTimeMs) ? saved : null;
  } catch {
    return null;
  }
}

// Call with each successful response. Returns true when the saved time changed.
export function recordServerTime(res, deviceNowMs = Date.now()) {
  try {
    if (!res || res.ok === false) return false;
    const serverTimeMs = serverTimeFromResponse(res);
    if (serverTimeMs === null) return false;
    const saved = readServerClock();
    if (saved && serverTimeMs <= saved.serverTimeMs) return false; // only a newer server time replaces it
    kvSet(SERVER_CLOCK_KEY, JSON.stringify({ serverTimeMs, deviceTimeMs: deviceNowMs }));
    return true;
  } catch {
    return false;
  }
}

// ISO text of the newest server time heard, or null if the phone never reached the server.
export function getLastServerSeenAt() {
  const saved = readServerClock();
  return saved ? new Date(saved.serverTimeMs).toISOString() : null;
}
