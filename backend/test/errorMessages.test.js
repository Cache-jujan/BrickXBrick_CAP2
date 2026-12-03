// C5: one plain sentence for unexpected failures, in every route.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { GENERIC_ERROR_MESSAGE } = require("../src/lib/errorMessages");
const messages = require("../../shared/i18n/messages.json");

test("the shared message says what happened and what to do next", () => {
  assert.equal(
    GENERIC_ERROR_MESSAGE,
    "Something went wrong on our side. Please try again. If it keeps happening, tell your System Administrator."
  );
});

test("no route or middleware sends 'Internal server error' or the old per-route wording any more", () => {
  const bad = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") && entry.name !== "errorMessages.js") {
        const src = fs.readFileSync(full, "utf8");
        if (/"Internal server error"|"Something went wrong\. Please try again\."/.test(src)) bad.push(path.relative(__dirname, full));
      }
    }
  })(path.join(__dirname, "../src"));
  assert.deepEqual(bad, []);
});

test("the sentence and the connection and timeout messages exist in every language", () => {
  for (const locale of ["en", "ceb", "fil"]) {
    for (const key of ["errors.server_generic", "errors.timeout", "errors.net_action"]) {
      assert.ok(messages[locale][key] && messages[locale][key].length > 10, `${locale} ${key}`);
    }
  }
  assert.equal(messages.en["errors.server_generic"], GENERIC_ERROR_MESSAGE, "the web translates this exact server sentence");
});
