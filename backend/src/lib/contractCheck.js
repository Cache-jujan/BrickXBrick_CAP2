// contractCheck.js (C8): the checklist shown after a contract is read.
//
// Pure functions. Given the values the reader found, it says for each field whether it is
//   ok       found and consistent
//   missing  not found in the document: the GM types it in
//   warning  found, but something does not add up: check it against the signed copy
//
// `code` names the problem so the web app can word it in the person's language; `values` are the
// numbers to put in the sentence. The server's English `flags` stay as they were.

const { round2, manilaToday } = require("./bomRules");

const SCALES = { thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
const UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/**
 * An amount in words as a number: "Two Million Five Hundred Thousand" -> 2500000,
 * "One Hundred Twenty-Five Thousand and 50/100" -> 125000.5. null when any word is not a number.
 */
function amountWordsToNumber(words) {
  let source = String(words || "").toLowerCase().replace(/,/g, " ");
  let cents = 0;
  const fraction = /\b(?:and\s+)?(\d{1,2})\s*\/\s*100\b/.exec(source);
  if (fraction) {
    cents = Number(fraction[1]) / 100;
    source = source.replace(fraction[0], " ");
  }
  const tokens = source.split(/[\s-]+/).filter((w) => w && w !== "and" && w !== "only" && w !== "pesos" && w !== "peso");
  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  for (const token of tokens) {
    if (token in UNITS) current += UNITS[token];
    else if (token in TENS) current += TENS[token];
    else if (token === "hundred") current = (current || 1) * 100;
    else if (token in SCALES) {
      total += (current || 1) * SCALES[token];
      current = 0;
    } else return null;
  }
  return round2(total + current + cents);
}

/**
 * The contract amount written in words next to the figure, e.g.
 * "CONTRACT AMOUNT shall be Two Million Five Hundred Thousand Pesos (P 2,500,000.00)".
 * Returns the words' value, or null when the contract only gives the figure.
 */
function readAmountInWords(flat) {
  const m = /CONTRACT\s+AMOUNT\s+shall\s+be\s+([A-Za-z][A-Za-z ,\-]*?(?:\s+and\s+\d{1,2}\s*\/\s*100)?)\s*(?:Pesos?\b|\()/i.exec(String(flat || ""));
  if (!m) return null;
  return amountWordsToNumber(m[1]);
}

const KEY_ORDER = ["contractDate", "ownerName", "contractorName", "contractAmount", "downPaymentPercent", "retentionPercent", "durationWorkingDays", "warrantyMonths"];
// What the form refuses to save without (lib/contractRules.js); the rest are worth having but optional.
const REQUIRED = new Set(["contractDate", "ownerName", "contractorName", "contractAmount", "downPaymentPercent", "retentionPercent"]);

/**
 * checks = [{ key, status, required, code?, values? }] in form order, and missing = the keys not found.
 * ctx = { amountInWords (number|null), downAmountMismatch ({ written, expected } | null),
 *         inconsistent (Set of field names the reader already flagged), today (YYYY-MM-DD) }
 */
function buildContractChecks(fields, ctx = {}) {
  const today = ctx.today || manilaToday();
  const inconsistent = ctx.inconsistent || new Set();
  const checks = KEY_ORDER.map((key) => {
    const item = { key, required: REQUIRED.has(key), status: "ok" };
    const value = fields[key];
    if (value === undefined || value === null || value === "") return { ...item, status: "missing", code: "not_found" };

    if (key === "contractDate" && String(value) > today) {
      return { ...item, status: "warning", code: "future_date", values: { date: value } };
    }
    if (key === "contractAmount") {
      if (!(Number(value) > 0)) return { ...item, status: "warning", code: "amount_not_positive" };
      if (typeof ctx.amountInWords === "number" && Math.abs(ctx.amountInWords - Number(value)) > 0.005) {
        return { ...item, status: "warning", code: "amount_words_mismatch", values: { words: ctx.amountInWords, figure: Number(value) } };
      }
    }
    if ((key === "downPaymentPercent" || key === "retentionPercent") && inconsistent.has(key)) {
      return { ...item, status: "warning", code: "rate_inconsistent", values: { percent: Number(value) } };
    }
    if (key === "downPaymentPercent" && ctx.downAmountMismatch) {
      return { ...item, status: "warning", code: "down_amount_mismatch", values: ctx.downAmountMismatch };
    }
    if (key === "durationWorkingDays" && !(Number(value) > 0)) {
      return { ...item, status: "warning", code: "duration_not_positive" };
    }
    return item;
  });
  return { checks, missing: checks.filter((c) => c.status === "missing").map((c) => c.key) };
}

module.exports = { amountWordsToNumber, readAmountInWords, buildContractChecks, KEY_ORDER };
