// bomAudit.js: what changed between the BOM as saved and the BOM the GM is saving.
// Pure (no database): returns audit events, the route writes them in the same transaction.
const { diffFields, auditValue } = require("./audit");
const { bomTotals } = require("./bomRules");

const ITEM_FIELDS = ["quantity", "unitCost", "unit", "description"];
const SECTION_FIELDS = ["laborRate", "laborAmount", "laborIncludedInItems", "costCategory", "name"];

function itemSummary(it) {
  return `${it.description} (${auditValue(it.quantity)} ${it.unit} x ${auditValue(it.unitCost)})`;
}

/**
 * @param existing  sections as loaded from the database (loadSections)
 * @param incoming  sections as validated from the request (validateBomPayload)
 * @param base      copied onto every event: { actor, projectId }
 */
function bomChangeEvents(existing, incoming, base = {}) {
  const events = [];
  const oldSections = new Map(existing.map((s) => [s.sectionId, s]));
  const oldItems = new Map();
  existing.forEach((s) => s.items.forEach((it) => oldItems.set(it.bomItemId, { item: it, section: s })));
  const keptItems = new Set();
  const keptSections = new Set();

  for (const s of incoming) {
    if (s.sectionId && oldSections.has(s.sectionId)) {
      keptSections.add(s.sectionId);
      const old = oldSections.get(s.sectionId);
      // an included-labour section has no rate or amount: normalise as the save does
      const next = {
        ...s,
        laborRate: s.laborIncludedInItems ? null : s.laborRate,
        laborAmount: s.laborIncludedInItems || s.laborRate !== null ? null : s.laborAmount,
      };
      events.push(
        ...diffFields(old, next, SECTION_FIELDS, {
          ...base, action: "bom_section_changed", entityType: "BomSection", entityId: s.sectionId, details: { section: old.name },
        })
      );
    } else {
      events.push({
        ...base, action: "bom_section_added", entityType: "BomSection", entityId: null,
        newValue: s.name, details: { section: s.name, items: s.items.length },
      });
    }
    for (const it of s.items) {
      const old = it.bomItemId ? oldItems.get(it.bomItemId) : null;
      if (old) {
        keptItems.add(it.bomItemId);
        events.push(
          ...diffFields(old.item, it, ITEM_FIELDS, {
            ...base, action: "bom_item_changed", entityType: "BomItem", entityId: it.bomItemId,
            details: { description: old.item.description, section: old.section.name },
          })
        );
      } else {
        events.push({
          ...base, action: "bom_item_added", entityType: "BomItem", entityId: null,
          newValue: itemSummary(it), details: { description: it.description, section: s.name },
        });
      }
    }
  }

  for (const [id, { item, section }] of oldItems) {
    if (!keptItems.has(id)) {
      events.push({
        ...base, action: "bom_item_removed", entityType: "BomItem", entityId: id,
        oldValue: itemSummary(item), details: { description: item.description, section: section.name },
      });
    }
  }
  for (const [id, old] of oldSections) {
    if (!keptSections.has(id)) {
      events.push({
        ...base, action: "bom_section_removed", entityType: "BomSection", entityId: id,
        oldValue: old.name, details: { section: old.name, items: old.items.length },
      });
    }
  }
  return events;
}

/** One row for an import: the BOM total before and after, and the file name. */
function bomImportEvent(existing, imported, fileName, base = {}) {
  const count = (sections) => sections.reduce((n, s) => n + s.items.length, 0);
  return {
    ...base,
    action: "bom_imported",
    entityType: "Bom",
    field: "total",
    oldValue: existing.length ? bomTotals(existing).total : null,
    newValue: bomTotals(imported).total,
    details: { fileName, itemsBefore: count(existing), itemsAfter: count(imported) },
  };
}

module.exports = { bomChangeEvents, bomImportEvent };
