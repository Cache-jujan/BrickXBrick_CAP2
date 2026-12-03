import test from "node:test";
import assert from "node:assert/strict";
import { describeAuditEvent, formatAuditValue } from "./auditLabels.js";

const MSG = {
  "audit.empty": "(none)",
  "audit.action.bom_item_changed": "Item changed",
  "audit.field.unitCost": "Unit cost",
  "audit.field.escalationRate": "Price increase allowance",
};
const t = (key) => MSG[key] ?? key;

test("money is shown in pesos, rates as percentages", () => {
  assert.equal(formatAuditValue("unitCost", "250", t), "₱250.00");
  assert.equal(formatAuditValue("escalationRate", "0.07", t), "7%");
  assert.equal(formatAuditValue("downPaymentPercent", "20", t), "20%");
  assert.equal(formatAuditValue("role", "Project Manager", t), "Project Manager");
  assert.equal(formatAuditValue("unitCost", null, t), "(none)");
});

test("a change reads old → new with the field's plain name", () => {
  const d = describeAuditEvent({ action: "bom_item_changed", field: "unitCost", oldValue: "250", newValue: "275", reason: null }, t);
  assert.deepEqual(d, { title: "Item changed", change: "Unit cost: ₱250.00 → ₱275.00", reason: "" });
});

test("an add shows the new text; a reason is passed through; unknown names fall back to the raw name", () => {
  const added = describeAuditEvent({ action: "bom_item_added", field: null, oldValue: null, newValue: "Sand (20 cu.m x 900)" }, t);
  assert.equal(added.change, "Sand (20 cu.m x 900)");
  assert.equal(added.title, "bom_item_added");
  const reopened = describeAuditEvent({ action: "bom_reopened", field: "status", oldValue: "Approved", newValue: "Draft", reason: "Client asked for a revision" }, t);
  assert.equal(reopened.change, "status: Approved → Draft");
  assert.equal(reopened.reason, "Client asked for a revision");
});
