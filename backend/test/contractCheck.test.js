// C8: the checklist after a contract is read: missing fields and things that do not add up.
const test = require("node:test");
const assert = require("node:assert/strict");
const { amountWordsToNumber, readAmountInWords, buildContractChecks } = require("../src/lib/contractCheck");
const { parseContractText } = require("../src/lib/contractExtract");

const TODAY = "2026-12-03";
const GOOD = {
  contractDate: "2026-11-12", ownerName: "Maria D. Santos", contractorName: "Sample Builders",
  contractAmount: 2500000, downPaymentPercent: 20, retentionPercent: 10, durationWorkingDays: 120, warrantyMonths: 12,
};
const byKey = (checks) => Object.fromEntries(checks.map((c) => [c.key, c]));

test("amounts in words are read to the peso", () => {
  assert.equal(amountWordsToNumber("Two Million Five Hundred Thousand"), 2500000);
  assert.equal(amountWordsToNumber("One Hundred Twenty-Five Thousand Pesos"), 125000);
  assert.equal(amountWordsToNumber("Three Hundred Thousand and 50/100"), 300000.5);
  assert.equal(amountWordsToNumber("Twelve Thousand Three Hundred Forty Five"), 12345);
  assert.equal(amountWordsToNumber("Two Million Cats"), null);
  assert.equal(amountWordsToNumber(""), null);
});

test("the words next to the contract amount are found, and absent words give null", () => {
  assert.equal(readAmountInWords("6. The CONTRACT AMOUNT shall be Two Million Five Hundred Thousand Pesos (P 2,500,000.00) payable"), 2500000);
  assert.equal(readAmountInWords("The CONTRACT AMOUNT shall be (P 2,500,000.00)"), null);
  assert.equal(readAmountInWords("nothing here"), null);
});

test("a complete, consistent contract has no missing field and no warning", () => {
  const { checks, missing } = buildContractChecks(GOOD, { today: TODAY, amountInWords: 2500000 });
  assert.deepEqual(missing, []);
  assert.ok(checks.every((c) => c.status === "ok"), JSON.stringify(checks));
});

test("a field that was not found is missing; the form's required ones are marked", () => {
  const { checks, missing } = buildContractChecks({ ...GOOD, contractAmount: undefined, warrantyMonths: undefined }, { today: TODAY });
  assert.deepEqual(missing, ["contractAmount", "warrantyMonths"]);
  const k = byKey(checks);
  assert.equal(k.contractAmount.required, true);
  assert.equal(k.warrantyMonths.required, false);
});

test("words that disagree with the figure, a future date and zero days are warnings", () => {
  const { checks } = buildContractChecks({ ...GOOD, contractDate: "2027-01-05", durationWorkingDays: 0 }, { today: TODAY, amountInWords: 2000000 });
  const k = byKey(checks);
  assert.equal(k.contractDate.code, "future_date");
  assert.equal(k.contractAmount.code, "amount_words_mismatch");
  assert.deepEqual(k.contractAmount.values, { words: 2000000, figure: 2500000 });
  assert.equal(k.durationWorkingDays.code, "duration_not_positive");
});

test("a rate the reader found inconsistent, and a down payment amount that does not match, are warnings", () => {
  const { checks } = buildContractChecks(GOOD, {
    today: TODAY,
    inconsistent: new Set(["retentionPercent"]),
    downAmountMismatch: { written: 400000, expected: 500000 },
  });
  const k = byKey(checks);
  assert.equal(k.retentionPercent.code, "rate_inconsistent");
  assert.equal(k.downPaymentPercent.code, "down_amount_mismatch");
});

const TEXT = [
  "This Construction Contract Agreement is made as of the 12th day of NOVEMBER, 2026 by MARIA D. SANTOS for TWO (2) STOREY RESIDENTIAL BUILDING at BARANGAY SAMPLE, TALISAY CITY, CEBU hereinafter referred to as the OWNERS and SAMPLE BUILDERS represented by the Contractor Manager JUAN P. DELA CRUZ with office address at 1F SAMPLE BLDG., Talisay City, Cebu hereinafter referred to as the CONTRACTOR.",
  "a. Down Payment - Twenty Percent (20%) of the Total Contract Price.",
  "DOWN PAYMENT AMOUNT: ₱ 500,000.00",
  "c. Retention - Ten Percent (10%) of the Total Contract Price to be released upon Turn-Over.",
  "6. Contract Amount. - The CONTRACT AMOUNT shall be Two Million Pesos (P 2,500,000.00)",
  "The CONTRACTOR warrants that the construction shall be completed within ONE HUNDRED - TWENTY (120) working days, excluding Sundays & Holidays.",
].join("\n");

test("reading a contract returns the checklist: a words/figure mismatch and a missing warranty", () => {
  const out = parseContractText(TEXT, { today: TODAY });
  const k = byKey(out.checks);
  assert.equal(k.contractAmount.code, "amount_words_mismatch");
  assert.equal(k.contractDate.status, "ok");
  assert.deepEqual(out.missing, ["warrantyMonths"]);
  assert.ok(out.flags.some((f) => f.field === "contractAmount" && f.level === "warning" && /in words/.test(f.message)));
});

test("a contract dated after today is flagged, even though the reader fills the field", () => {
  const out = parseContractText(TEXT.replace("12th day of NOVEMBER, 2026", "12th day of DECEMBER, 2026"), { today: "2026-11-30" });
  assert.equal(byKey(out.checks).contractDate.code, "future_date");
  assert.equal(out.fields.contractDate, "2026-12-12");
});
