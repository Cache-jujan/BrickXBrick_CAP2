// C6: the audit trail helpers: diffFields, recordAudit, the BOM change events and the read filters.
const test = require("node:test");
const assert = require("node:assert/strict");
const { auditValue, sameValue, actorOf, recordAudit, recordAudits, diffFields } = require("../src/lib/audit");
const { bomChangeEvents, bomImportEvent } = require("../src/lib/bomAudit");

const ACTOR = { id: "11111111-1111-4111-8111-111111111111", role: "General Manager" };
const PROJECT = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";
const SECTION = "44444444-4444-4444-8444-444444444444";

test("values are stored as text and numbers compare by value", () => {
  assert.equal(auditValue(250), "250");
  assert.equal(auditValue("250.00"), "250");
  assert.equal(auditValue(275.5), "275.5");
  assert.equal(auditValue(0.1 + 0.2), "0.3", "float noise is dropped");
  assert.equal(auditValue(null), null);
  assert.equal(auditValue(undefined), null);
  assert.equal(auditValue("  "), null);
  assert.equal(auditValue(true), "true");
  assert.equal(auditValue("Cement"), "Cement");
  assert.equal(auditValue("x".repeat(5000)).length, 2000);
  assert.ok(sameValue(250, "250.00"));
  assert.ok(sameValue(null, undefined));
  assert.ok(!sameValue(250, 275));
});

test("diffFields returns one event per changed field and none for the rest", () => {
  const before = { unitCost: "250.00", quantity: 10, unit: "bag", description: "Cement" };
  const after = { unitCost: 275, quantity: 10, unit: "bag", description: "Cement" };
  const events = diffFields(before, after, ["unitCost", "quantity", "unit"], { action: "bom_item_changed", entityType: "BomItem" });
  assert.deepEqual(events, [
    { action: "bom_item_changed", entityType: "BomItem", field: "unitCost", oldValue: "250", newValue: "275" },
  ]);
});

test("diffFields reports every changed field, treats a missing field as unchanged and a cleared one as a change", () => {
  const events = diffFields(
    { a: 1, b: "x", c: "keep", d: null },
    { a: 2, b: null, d: "now set" },
    ["a", "b", "c", "d"]
  );
  assert.deepEqual(events.map((e) => [e.field, e.oldValue, e.newValue]), [
    ["a", "1", "2"],
    ["b", "x", null],
    ["d", null, "now set"],
  ]);
  assert.deepEqual(diffFields({ a: 1 }, { a: 1 }, ["a"]), []);
  assert.deepEqual(diffFields(null, { a: 1 }, ["a"]), [{ field: "a", oldValue: null, newValue: "1" }]);
});

function fakeClient() {
  const calls = [];
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ eventid: "e1" }] }; } };
}

test("recordAudit writes one row through the given transaction client", async () => {
  const client = fakeClient();
  await recordAudit(client, {
    actor: ACTOR, projectId: PROJECT, action: "bom_item_changed", entityType: "BomItem", entityId: ITEM,
    field: "unitCost", oldValue: 250, newValue: "275.00", reason: null, details: { description: "Cement" },
  });
  assert.equal(client.calls.length, 1);
  assert.match(client.calls[0].sql, /INSERT INTO audit_events/);
  assert.deepEqual(client.calls[0].params, [
    ACTOR.id, "General Manager", "bom_item_changed", "BomItem", ITEM, PROJECT, "unitCost", "250", "275", null, '{"description":"Cement"}',
  ]);
});

test("recordAudit needs a client, an action and an entity type", async () => {
  await assert.rejects(() => recordAudit(null, { action: "x", entityType: "Y" }), /transaction client/);
  await assert.rejects(() => recordAudit(fakeClient(), { entityType: "Y" }), /action/);
  await assert.rejects(() => recordAudit(fakeClient(), { action: "x" }), /entityType/);
});

test("a value that is not an id is never stored as one", async () => {
  const client = fakeClient();
  await recordAudit(client, { actor: { id: "not-a-uuid", role: "System Administrator" }, action: "a", entityType: "User", entityId: "bad" });
  assert.equal(client.calls[0].params[0], null);
  assert.equal(client.calls[0].params[4], null);
});

test("recordAudits writes in order; actorOf reads req.user", async () => {
  const client = fakeClient();
  await recordAudits(client, [
    { actor: ACTOR, action: "first", entityType: "Bom" },
    { actor: ACTOR, action: "second", entityType: "Bom" },
  ]);
  assert.deepEqual(client.calls.map((c) => c.params[2]), ["first", "second"]);
  assert.deepEqual(actorOf(ACTOR), { actorId: ACTOR.id, actorRole: "General Manager" });
  assert.deepEqual(actorOf(undefined), { actorId: null, actorRole: null });
});

// BOM edits

const existing = () => [
  {
    sectionId: SECTION, name: "Concrete Works", costCategory: "Materials & Labor",
    laborRate: 0.5, laborAmount: null, laborIncludedInItems: false,
    items: [
      { bomItemId: ITEM, description: "Cement", quantity: 100, unit: "bag", unitCost: 250 },
      { bomItemId: "55555555-5555-4555-8555-555555555555", description: "Sand", quantity: 20, unit: "cu.m", unitCost: 900 },
    ],
  },
];
const incoming = () => [
  {
    sectionId: SECTION, name: "Concrete Works", costCategory: "Materials & Labor",
    laborRate: 0.5, laborAmount: null, laborIncludedInItems: false,
    items: [
      { bomItemId: ITEM, description: "Cement", quantity: 100, unit: "bag", unitCost: 250 },
      { bomItemId: "55555555-5555-4555-8555-555555555555", description: "Sand", quantity: 20, unit: "cu.m", unitCost: 900 },
    ],
  },
];
const base = { actor: ACTOR, projectId: PROJECT };

test("saving a BOM with nothing changed writes nothing", () => {
  assert.deepEqual(bomChangeEvents(existing(), incoming(), base), []);
});

test("Cement unit cost P250.00 -> P275.00 is one event with both values and the item named", () => {
  const next = incoming();
  next[0].items[0].unitCost = 275;
  const events = bomChangeEvents(existing(), next, base);
  assert.equal(events.length, 1);
  assert.deepEqual(
    { ...events[0] },
    {
      actor: ACTOR, projectId: PROJECT, action: "bom_item_changed", entityType: "BomItem", entityId: ITEM,
      details: { description: "Cement", section: "Concrete Works" }, field: "unitCost", oldValue: "250", newValue: "275",
    }
  );
});

test("quantity, labour rate and cost category changes each get their own row", () => {
  const next = incoming();
  next[0].items[1].quantity = 25;
  next[0].laborRate = 0.6;
  next[0].costCategory = "Overhead & Contingency";
  const events = bomChangeEvents(existing(), next, base);
  assert.deepEqual(
    events.map((e) => [e.action, e.field, e.oldValue, e.newValue]).sort(),
    [
      ["bom_item_changed", "quantity", "20", "25"],
      ["bom_section_changed", "costCategory", "Materials & Labor", "Overhead & Contingency"],
      ["bom_section_changed", "laborRate", "0.5", "0.6"],
    ]
  );
});

test("switching a section to a fixed labour amount records the rate removed and the amount added", () => {
  const next = incoming();
  next[0].laborRate = null;
  next[0].laborAmount = 11700;
  const events = bomChangeEvents(existing(), next, base);
  assert.deepEqual(events.map((e) => [e.field, e.oldValue, e.newValue]), [["laborRate", "0.5", null], ["laborAmount", null, "11700"]]);
});

test("added and removed items and sections are recorded", () => {
  const next = incoming();
  next[0].items.pop();
  next[0].items.push({ bomItemId: null, description: "Gravel", quantity: 5, unit: "cu.m", unitCost: 1200 });
  next.push({ sectionId: null, name: "Roofing", items: [], costCategory: "Materials & Labor" });
  const events = bomChangeEvents(existing(), next, base);
  assert.deepEqual(events.map((e) => e.action).sort(), ["bom_item_added", "bom_item_removed", "bom_section_added"]);
  assert.match(events.find((e) => e.action === "bom_item_removed").oldValue, /Sand/);
  assert.match(events.find((e) => e.action === "bom_item_added").newValue, /Gravel/);

  const gone = bomChangeEvents(existing(), [], base);
  assert.deepEqual(gone.map((e) => e.action).sort(), ["bom_item_removed", "bom_item_removed", "bom_section_removed"]);
});

test("an import is one row: old and new total, and the file name", () => {
  const imported = [{ name: "All", items: [{ description: "X", quantity: 10, unit: "pc", unitCost: 100 }], laborRate: null, laborAmount: null, laborIncludedInItems: false }];
  const event = bomImportEvent(existing(), imported, "bom-v2.xlsx", base);
  assert.equal(event.action, "bom_imported");
  assert.equal(event.field, "total");
  assert.equal(event.newValue, 1000);
  assert.ok(event.oldValue > 1000);
  assert.deepEqual(event.details, { fileName: "bom-v2.xlsx", itemsBefore: 2, itemsAfter: 1 });
  assert.equal(bomImportEvent([], imported, "first.xlsx", base).oldValue, null);
});
