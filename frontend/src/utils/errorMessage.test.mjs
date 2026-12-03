import test from "node:test";
import assert from "node:assert/strict";
import { describeApiError } from "./errorMessage.js";

const t = (key) => `[${key}]`;
const FALLBACK = "Couldn't save. Try again.";
const http = (status, data) => ({ response: { status, data }, message: `Request failed with status code ${status}` });

test("the server's own message for a mistake is shown as is", () => {
  assert.equal(describeApiError(http(400, { error: "Project name is required" }), FALLBACK, t), "Project name is required");
  assert.equal(describeApiError(http(409, { error: "That username is already taken." }), FALLBACK, t), "That username is already taken.");
});

test("a 5xx without a message becomes the shared plain message, never 'status code 500'", () => {
  assert.equal(describeApiError(http(500, {}), FALLBACK, t), "[errors.server_generic]");
  assert.equal(describeApiError(http(502, "<html>Bad gateway</html>"), FALLBACK, t), "[errors.server_generic]");
});

test("the server's own generic wording is shown in the chosen language", () => {
  assert.equal(describeApiError(http(500, { error: "Internal server error" }), FALLBACK, t), "[errors.server_generic]");
  assert.equal(describeApiError(http(500, { error: "Something went wrong. Please try again." }), FALLBACK, t), "[errors.server_generic]");
  assert.equal(
    describeApiError(http(500, { error: "Something went wrong on our side. Please try again. If it keeps happening, tell your System Administrator." }), FALLBACK, t),
    "[errors.server_generic]"
  );
});

test("a 5xx with a specific message keeps it", () => {
  assert.equal(describeApiError(http(503, { error: "Could not refresh the sign-in right now. Try again shortly." }), FALLBACK, t), "Could not refresh the sign-in right now. Try again shortly.");
});

test("no response at all is a plain connection message, not 'Network Error'", () => {
  assert.equal(describeApiError({ request: {}, code: "ERR_NETWORK", message: "Network Error" }, FALLBACK, t), "[errors.net_action]");
  assert.equal(describeApiError({ message: "Network Error" }, FALLBACK, t), "[errors.net_action]");
});

test("a timeout is its own plain message", () => {
  assert.equal(describeApiError({ request: {}, code: "ECONNABORTED", message: "timeout of 10000ms exceeded" }, FALLBACK, t), "[errors.timeout]");
});

test("a 4xx without a message and an unrelated error use the page's fallback", () => {
  assert.equal(describeApiError(http(404, {}), FALLBACK, t), FALLBACK);
  assert.equal(describeApiError(new Error("boom"), FALLBACK, t), FALLBACK);
  assert.equal(describeApiError(undefined, FALLBACK, t), FALLBACK);
});
