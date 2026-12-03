// F2: Bill of Materials totals, review warnings and edit validation.
// Pure functions (no database) so they can be unit tested.
//
// Labor follows the spreadsheet: per section, either a rate of the section's
// material cost (=G35*0.5), a fixed amount (11,700), included in the item
// prices (Glass Walls and Doors: "LABOR-MATERIAL COST"), or none.

const { stripHidden } = require("./inputRules");

const LABOR_MODES = ["rate", "amount", "included", "none"];

// Adviser item 6: what kind of cost each section is, so the BOM explains the
// whole budget. Follows the DPWH split of direct costs (materials, labor,
// equipment) and indirect costs (overhead, fees, permits). Same list as the
// bomsections_cost_category_check constraint (migration 038).
const COST_CATEGORIES = [
  "Materials & Labor",
  "Manpower",
  "Equipment",
  "Utilities",
  "Travel & Transport",
  "Professional Fees",
  "Permits & Documentation",
  "Overhead & Contingency",
];
const DEFAULT_COST_CATEGORY = COST_CATEGORIES[0];
// Highest escalation allowance a BOM can carry, as a fraction (0.1 = 10%). A larger rate is rejected.
const MAX_ESCALATION_RATE = 0.1;

function categoryOf(section) {
  return COST_CATEGORIES.includes(section?.costCategory) ? section.costCategory : DEFAULT_COST_CATEGORY;
}

// Guess the category of a section imported from a file, from its name. Only
// item-less (lump-sum) sections are guessed; sections with materials stay
// 'Materials & Labor'. The GM can change it before approving.
const CATEGORY_KEYWORDS = [
  [/overhead|supervision|contingenc|profit|mark-?up/i, "Overhead & Contingency"],
  [/permit|licen[cs]e|clearance|documentation|notar/i, "Permits & Documentation"],
  [/architect|engineer|design|consult|survey|professional|plans?\b/i, "Professional Fees"],
  [/transport|hauling|haul|mobili[sz]|delivery|freight|trucking/i, "Travel & Transport"],
  [/water|electric|power|generator|utilit|internet/i, "Utilities"],
  [/equipment|rental|scaffold|mixer|backhoe|crane/i, "Equipment"],
  [/foreman|manpower|daily|workers|labou?r force|man-?days?/i, "Manpower"],
];

function guessCostCategory(section) {
  if ((section.items || []).length > 0) return DEFAULT_COST_CATEGORY;
  const text = `${section.name || ""} ${section.subheading || ""}`;
  const hit = CATEGORY_KEYWORDS.find(([re]) => re.test(text));
  return hit ? hit[1] : DEFAULT_COST_CATEGORY;
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function laborModeOf(section) {
  if (section.laborIncludedInItems) return "included";
  if (num(section.laborRate) !== null) return "rate";
  if (num(section.laborAmount) !== null) return "amount";
  return "none";
}

function sectionTotals(section) {
  const materials = round2(
    (section.items || []).reduce((sum, it) => sum + round2(num(it.quantity) * num(it.unitCost)), 0)
  );
  const mode = laborModeOf(section);
  let labor = 0;
  if (mode === "rate") labor = round2(materials * num(section.laborRate));
  else if (mode === "amount") labor = round2(num(section.laborAmount));
  return { materials, labor, total: round2(materials + labor), laborMode: mode };
}

// total = the BOM total (what the client agrees to). byCategory = the same
// total split by cost category, every category listed in order (0 when unused).
function bomTotals(sections) {
  let materials = 0;
  let labor = 0;
  let itemCount = 0;
  const byCategory = Object.fromEntries(COST_CATEGORIES.map((c) => [c, 0]));
  for (const s of sections) {
    const t = sectionTotals(s);
    materials += t.materials;
    labor += t.labor;
    itemCount += (s.items || []).length;
    byCategory[categoryOf(s)] = round2(byCategory[categoryOf(s)] + t.total);
  }
  materials = round2(materials);
  labor = round2(labor);
  return { materials, labor, total: round2(materials + labor), itemCount, sectionCount: sections.length, byCategory };
}

/**
 * Adviser item 6: Target Budget = the price agreed with the client + an
 * allowance for construction-year price increases. The agreed price itself
 * never changes. Returns { contractPrice, escalationRate, escalationAllowance, targetBudget }.
 */
function budgetWithEscalation(contractPrice, escalationRate = 0) {
  const base = round2(Number(contractPrice) || 0);
  const rate = Number(escalationRate) || 0;
  const allowance = round2(base * rate);
  return { contractPrice: base, escalationRate: rate, escalationAllowance: allowance, targetBudget: round2(base + allowance) };
}

/** Escalation fields of a PUT body; undefined when the body doesn't set them. */
function validateEscalation(body) {
  if (body?.escalationRate === undefined && body?.escalationNote === undefined) return undefined;
  const errors = [];
  const rate = body.escalationRate === undefined ? undefined : num(body.escalationRate);
  if (body.escalationRate !== undefined && (rate === null || rate < 0 || rate > MAX_ESCALATION_RATE)) {
    errors.push({ field: "escalationRate", message: "The escalation allowance must be between 0% and 10%" });
  }
  let note;
  if (body.escalationNote !== undefined) {
    note = typeof body.escalationNote === "string" ? body.escalationNote.trim() : "";
    if (note.length > 500) errors.push({ field: "escalationNote", message: "The note is too long (500 characters max)" });
    note = note || null;
  }
  if (errors.length) {
    const err = new Error(errors[0].message);
    err.status = 400;
    err.details = { errors };
    throw err;
  }
  return { escalationRate: rate === undefined ? undefined : Math.round(rate * 10000) / 10000, escalationNote: note };
}

// ₱541,975 or ₱270,987.50 (centavos only when there are any)
const peso = (n) => {
  const v = Number(n);
  const d = Number.isInteger(round2(v)) ? 0 : 2;
  return `₱${v.toLocaleString("en-PH", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

function differs(a, b) {
  return a !== null && b !== null && Math.abs(num(a) - num(b)) > 0.005;
}

// "PVC ELBOW 2"X45" -> "PVC ELBOW"
function familyKey(description) {
  const words = String(description).toUpperCase().replace(/[^A-Z ]/g, " ").split(/\s+/).filter((w) => w.length > 1);
  return words.slice(0, 2).join(" ");
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Review warnings. Nothing here blocks saving; the GM confirms them on approve.
 * level "warning": a figure doesn't match the signed file, or looks unusual.
 * level "info":    worth knowing, not a problem (e.g. the same material in two
 *                  sections with different units; they're tracked separately).
 */
function buildBomWarnings(
  sections,
  { statedTotal = null, escalationRate = null, constructionStartDate = null, today = manilaToday() } = {}
) {
  const warnings = [];

  // Adviser item 6: prices agreed this year rise by the time construction
  // starts next year. Only checked when the caller knows the rate.
  if (escalationRate !== null && constructionStartDate) {
    const buildYear = Number(String(constructionStartDate).slice(0, 4));
    const thisYear = Number(today.slice(0, 4));
    if (Number(escalationRate) === 0 && buildYear > thisYear) {
      warnings.push({
        level: "warning",
        code: "NO_ESCALATION",
        message: `Construction starts in ${buildYear} but this BOM has no escalation allowance. Prices usually rise by then; the adviser suggests 5 to 6%.`,
      });
    }
    const hasIndirect = sections.some((s) => categoryOf(s) === "Overhead & Contingency");
    if (Number(escalationRate) === 0 && !hasIndirect) {
      warnings.push({
        level: "info",
        code: "NO_CONTINGENCY",
        message: "There is no Overhead & Contingency cost and no escalation allowance, so the budget has no buffer for surprises.",
      });
    }
  }

  sections.forEach((s, si) => {
    const t = sectionTotals(s);
    const label = s.name || `Section ${si + 1}`;
    // A section with no items is fine when it is a lump sum (e.g. demolition,
    // overhead); it is only a problem when it adds nothing to the total.
    if ((!s.items || s.items.length === 0) && t.total === 0) {
      warnings.push({ level: "warning", code: "EMPTY_SECTION", section: si, message: `${label} has no items and no amount.` });
    }
    if (differs(t.materials, num(s.statedMaterialTotal))) {
      warnings.push({
        level: "warning",
        code: "SECTION_MATERIALS_MISMATCH",
        section: si,
        message: `${label}: materials add up to ${peso(t.materials)}, but the file says ${peso(s.statedMaterialTotal)}.`,
      });
    }
    if (t.laborMode !== "included" && differs(t.labor, num(s.statedLaborAmount))) {
      warnings.push({
        level: "warning",
        code: "SECTION_LABOR_MISMATCH",
        section: si,
        message: `${label}: labor is ${peso(t.labor)}, but the file says ${peso(s.statedLaborAmount)}.`,
      });
    }
  });

  const totals = bomTotals(sections);
  if (differs(totals.total, num(statedTotal))) {
    warnings.push({
      level: "warning",
      code: "TOTAL_MISMATCH",
      message: `The BOM adds up to ${peso(totals.total)}, but the file's total project cost is ${peso(statedTotal)}.`,
    });
  }

  // Unit costs far from similar items (e.g. one elbow at ₱453 where the others are ₱45–₱65).
  const families = new Map();
  sections.forEach((s, si) =>
    (s.items || []).forEach((it, ii) => {
      const key = familyKey(it.description);
      if (!key.includes(" ")) return; // needs two words to compare like with like
      if (!families.has(key)) families.set(key, []);
      families.get(key).push({ si, ii, it });
    })
  );
  for (const members of families.values()) {
    if (members.length < 3) continue;
    for (const m of members) {
      const others = members.filter((o) => o !== m).map((o) => num(o.it.unitCost)).filter((v) => v > 0);
      if (others.length < 2) continue;
      const med = median(others);
      const cost = num(m.it.unitCost);
      if (med > 0 && cost >= med * 5) {
        warnings.push({
          level: "warning",
          code: "UNUSUAL_UNIT_COST",
          section: m.si,
          item: m.ii,
          message: `${m.it.description} (${sections[m.si].name}) costs ${peso(cost)} per ${m.it.unit}; similar items cost about ${peso(med)}.`,
        });
      }
    }
  }

  // Same description in several sections with different units: tracked separately.
  const byDescription = new Map();
  sections.forEach((s, si) =>
    (s.items || []).forEach((it) => {
      const key = String(it.description).toUpperCase().replace(/\s+/g, " ").trim();
      if (!byDescription.has(key)) byDescription.set(key, []);
      byDescription.get(key).push({ section: s.name, unit: String(it.unit).trim(), si });
    })
  );
  for (const [desc, uses] of byDescription) {
    const units = new Set(uses.map((u) => u.unit.toLowerCase().replace(/[.\s]/g, "")));
    if (uses.length > 1 && units.size > 1) {
      warnings.push({
        level: "info",
        code: "SAME_ITEM_DIFFERENT_UNITS",
        message: `${desc} appears as ${uses.map((u) => `${u.unit} (${u.section})`).join(" and ")}. They are tracked separately.`,
      });
    }
  }

  return warnings;
}

function fieldError(errors, path, message) {
  errors.push({ field: path, message });
}

/**
 * Validates the GM's edited BOM (PUT). Returns normalized sections:
 * [{ sectionId|null, name, subheading, laborRate, laborAmount,
 *    laborIncludedInItems, items: [{ bomItemId|null, description, quantity, unit, unitCost }] }]
 * Throws 400 with a list of field errors.
 */
function validateBomPayload(body) {
  const errors = [];
  const sections = Array.isArray(body?.sections) ? body.sections : null;
  if (!sections) {
    const err = new Error("sections must be a list");
    err.status = 400;
    throw err;
  }
  if (sections.length > 100) fieldError(errors, "sections", "A BOM can have at most 100 sections");

  let itemCount = 0;
  const out = sections.map((s, si) => {
    const p = `sections[${si}]`;
    const name = typeof s?.name === "string" ? stripHidden(s.name).replace(/\s+/g, " ").trim() : "";
    if (!name) fieldError(errors, `${p}.name`, "Section name is required");
    if (name.length > 150) fieldError(errors, `${p}.name`, "Section name is too long (150 max)");
    const subheading = typeof s?.subheading === "string" && stripHidden(s.subheading).trim() ? stripHidden(s.subheading).trim().slice(0, 200) : null;
    const costCategory = s?.costCategory === undefined || s?.costCategory === null ? DEFAULT_COST_CATEGORY : s.costCategory;
    if (!COST_CATEGORIES.includes(costCategory)) {
      fieldError(errors, `${p}.costCategory`, `Cost category must be one of: ${COST_CATEGORIES.join(", ")}`);
    }

    const mode = s?.laborMode ?? "none";
    if (!LABOR_MODES.includes(mode)) fieldError(errors, `${p}.laborMode`, `Labor must be one of: ${LABOR_MODES.join(", ")}`);
    let laborRate = null;
    let laborAmount = null;
    if (mode === "rate") {
      laborRate = num(s.laborRate);
      if (laborRate === null || laborRate < 0 || laborRate > 10) {
        fieldError(errors, `${p}.laborRate`, "Labor rate must be between 0 and 10 (e.g. 0.5 for 50%)");
      }
    } else if (mode === "amount") {
      laborAmount = num(s.laborAmount);
      if (laborAmount === null || laborAmount < 0) fieldError(errors, `${p}.laborAmount`, "Labor amount must be 0 or more");
    }

    const items = Array.isArray(s?.items) ? s.items : [];
    itemCount += items.length;
    const normItems = items.map((it, ii) => {
      const ip = `${p}.items[${ii}]`;
      const description = typeof it?.description === "string" ? stripHidden(it.description).replace(/\s+/g, " ").trim() : "";
      const unit = typeof it?.unit === "string" ? stripHidden(it.unit).trim() : "";
      const quantity = num(it?.quantity);
      const unitCost = num(it?.unitCost);
      if (!description) fieldError(errors, `${ip}.description`, "Description is required");
      if (description.length > 200) fieldError(errors, `${ip}.description`, "Description is too long (200 max)");
      if (!unit) fieldError(errors, `${ip}.unit`, "Unit is required");
      if (unit.length > 30) fieldError(errors, `${ip}.unit`, "Unit is too long (30 max)");
      if (quantity === null || quantity <= 0) fieldError(errors, `${ip}.quantity`, "Quantity must be more than 0");
      if (quantity !== null && quantity >= 1e10) fieldError(errors, `${ip}.quantity`, "Quantity is too large");
      if (unitCost === null || unitCost < 0) fieldError(errors, `${ip}.unitCost`, "Unit cost must be 0 or more");
      if (unitCost !== null && unitCost >= 1e10) fieldError(errors, `${ip}.unitCost`, "Unit cost is too large");
      if (quantity !== null && unitCost !== null && quantity < 1e10 && unitCost < 1e10 && quantity * unitCost >= 1e13) {
        fieldError(errors, `${ip}.unitCost`, "Quantity times unit cost is too large");
      }
      return {
        bomItemId: typeof it?.bomItemId === "string" ? it.bomItemId : null,
        description,
        unit,
        quantity: quantity === null ? null : round2(quantity),
        unitCost: unitCost === null ? null : round2(unitCost),
      };
    });

    return {
      sectionId: typeof s?.sectionId === "string" ? s.sectionId : null,
      name,
      subheading,
      costCategory,
      laborRate,
      laborAmount: laborAmount === null ? null : round2(laborAmount),
      laborIncludedInItems: mode === "included",
      items: normItems,
    };
  });
  if (itemCount > 2000) fieldError(errors, "sections", "A BOM can have at most 2000 items");

  if (errors.length) {
    const err = new Error(errors.length === 1 ? errors[0].message : `${errors.length} fields need fixing`);
    err.status = 400;
    err.details = { errors };
    throw err;
  }
  return out;
}

// Today's date in the Philippines (YYYY-MM-DD), whatever timezone the server runs in.
function manilaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(now);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Adviser item 5: the client agrees to the BOM outside the system; approving
 * it records when and with whom. Returns { clientAgreedOn, clientAgreedBy,
 * agreementRef } or throws-ready errors [{ field, message }].
 */
function validateClientAgreement(body, today = manilaToday()) {
  const errors = [];
  const on = typeof body?.clientAgreedOn === "string" ? body.clientAgreedOn.trim() : "";
  const by = typeof body?.clientAgreedBy === "string" ? body.clientAgreedBy.trim().replace(/\s+/g, " ") : "";
  const refRaw = typeof body?.agreementRef === "string" ? body.agreementRef.trim() : "";

  const parsed = ISO_DATE_RE.test(on) ? new Date(`${on}T00:00:00Z`) : null;
  if (!on) {
    errors.push({ field: "clientAgreedOn", message: "Enter the date the client agreed to the BOM" });
  } else if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== on) {
    errors.push({ field: "clientAgreedOn", message: "The agreement date isn't a real date" });
  } else if (on > today) {
    errors.push({ field: "clientAgreedOn", message: "The agreement date can't be in the future" });
  }
  if (by.length < 2) {
    errors.push({ field: "clientAgreedBy", message: "Enter who agreed for the client (their name)" });
  } else if (by.length > 150) {
    errors.push({ field: "clientAgreedBy", message: "The name is too long (150 characters max)" });
  }
  // Required: every approval is traceable to the signed contract or agreement.
  const ref = refRaw.replace(/\s+/g, " ");
  if (!ref) {
    errors.push({ field: "agreementRef", message: "Enter the agreement or contract reference number" });
  } else if (ref.length < 2) {
    errors.push({ field: "agreementRef", message: "The reference number must be at least 2 characters" });
  } else if (ref.length > 100) {
    errors.push({ field: "agreementRef", message: "The reference is too long (100 characters max)" });
  }
  return { errors, value: { clientAgreedOn: on, clientAgreedBy: by, agreementRef: ref || null } };
}

/** What must be true before the GM can approve. Returns a list of problems. */
function approvalProblems(sections) {
  const problems = [];
  const totals = bomTotals(sections);
  if (totals.itemCount === 0) problems.push("The BOM has no items.");
  if (totals.total <= 0) problems.push("The BOM total must be more than ₱0.");
  return problems;
}

module.exports = {
  LABOR_MODES,
  COST_CATEGORIES,
  DEFAULT_COST_CATEGORY,
  MAX_ESCALATION_RATE,
  categoryOf,
  guessCostCategory,
  budgetWithEscalation,
  validateEscalation,
  round2,
  laborModeOf,
  sectionTotals,
  bomTotals,
  buildBomWarnings,
  validateBomPayload,
  validateClientAgreement,
  manilaToday,
  approvalProblems,
  familyKey,
};
