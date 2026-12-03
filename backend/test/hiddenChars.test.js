// Invisible look-alike characters (text-direction overrides, zero-width spaces) are removed
// from typed text and from BOM files, so two names that look the same really are the same.
const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { stripHidden, text } = require("../src/lib/inputRules");
const { parseBomWorkbook } = require("../src/lib/bomImport");
const { validateBomPayload } = require("../src/lib/bomRules");

const RLO = "‮";
const ZWSP = "​";

test("stripHidden removes direction overrides, zero-width spaces and the byte-order mark", () => {
  assert.equal(stripHidden(`photo${RLO}gnp.exe`), "photognp.exe");
  assert.equal(stripHidden(`Zero${ZWSP}width${ZWSP}spaces`), "Zerowidthspaces");
  assert.equal(stripHidden("﻿Cement­"), "Cement");
  assert.equal(stripHidden(`a⁦b⁩c`), "abc");
});

test("stripHidden keeps ordinary text, emoji and joiners used by emoji families", () => {
  assert.equal(stripHidden("Semento 🧱 ₱100"), "Semento 🧱 ₱100");
  assert.equal(stripHidden("👨‍👩‍👧"), "👨‍👩‍👧");
  assert.equal(stripHidden(5), 5);
  assert.equal(stripHidden(null), null);
});

test("typed text fields drop the hidden characters too", () => {
  assert.equal(text(`Juan${ZWSP} Cruz${RLO}`, { field: "x", max: 50 }), "Juan Cruz");
  assert.equal(text(`${ZWSP}${RLO}`, { field: "x", max: 50 }), null);
});

test("BOM edit validation cleans section name, sub-heading, description and unit", () => {
  const out = validateBomPayload({
    sections: [
      {
        name: `STRUC${ZWSP}TURAL${RLO}`,
        subheading: `Note${ZWSP}`,
        laborMode: "none",
        items: [{ bomItemId: null, description: `Cement${ZWSP} ${RLO}gnp.exe`, quantity: 1, unit: `p${ZWSP}cs`, unitCost: 10 }],
      },
    ],
  });
  assert.equal(out[0].name, "STRUCTURAL");
  assert.equal(out[0].subheading, "Note");
  assert.equal(out[0].items[0].description, "Cement gnp.exe");
  assert.equal(out[0].items[0].unit, "pcs");
});

test("a BOM file with hidden characters in item names is imported with them removed", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOM");
  ws.getCell("A1").value = "PROJECT:";
  ws.getCell("B1").value = "Test";
  ["SCOPE", "DESCRIPTION", "QUANTITY", "UNIT", "UNIT COST", "COST", "TOTAL"].forEach((h, i) => (ws.getCell(6, i + 1).value = h));
  ws.getCell("A7").value = "STRUCTURAL";
  const rows = [`RTL override ${RLO}gnp.exe`, `Zero${ZWSP}width${ZWSP}spaces`];
  rows.forEach((d, i) => {
    const r = 8 + i;
    ws.getCell(r, 2).value = d;
    ws.getCell(r, 3).value = 1;
    ws.getCell(r, 4).value = "pcs";
    ws.getCell(r, 5).value = 10;
    ws.getCell(r, 6).value = 10;
  });
  const bom = await parseBomWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
  const names = bom.sections.flatMap((s) => s.items.map((i) => i.description));
  assert.deepEqual(names, ["RTL override gnp.exe", "Zerowidthspaces"]);
  for (const n of names) assert.doesNotMatch(n, /[​‮]/);
});

test("BOM import skips a row whose numbers are too big for the database instead of failing the whole save", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("BOM");
  ws.getCell("A1").value = "PROJECT:";
  ["SCOPE", "DESCRIPTION", "QUANTITY", "UNIT", "UNIT COST", "COST", "TOTAL"].forEach((h, i) => (ws.getCell(6, i + 1).value = h));
  ws.getCell("A7").value = "STRUCTURAL";
  const rows = [["Normal", 1, 10], ["Huge unit cost", 1, 1e15], ["Huge quantity", 1e12, 5], ["Big times big", 9e9, 9e9]];
  rows.forEach(([d, q, c], i) => {
    const r = 8 + i;
    ws.getCell(r, 2).value = d; ws.getCell(r, 3).value = q; ws.getCell(r, 4).value = "pcs"; ws.getCell(r, 5).value = c;
  });
  const bom = await parseBomWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepEqual(bom.sections.flatMap((s) => s.items.map((i) => i.description)), ["Normal"]);
  assert.equal(bom.skippedRows.length, 3);
  assert.match(bom.skippedRows[0].reason, /too large/);
});

test("BOM edit validation refuses a line whose quantity times unit cost overflows the cost column", () => {
  assert.throws(() => validateBomPayload({
    sections: [{ name: "A", laborMode: "none", items: [{ bomItemId: null, description: "x", quantity: 9e9, unit: "pcs", unitCost: 9e9 }] }],
  }), /too large/);
});
