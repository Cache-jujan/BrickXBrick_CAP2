// auditLabels.js: turns one audit event from the server into plain words for the History table.
// Pure (no React): `t` is the translate function, so it can be tested and works in any language.

const PESO = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2 });

const MONEY_FIELDS = new Set(["budget", "contractAmount", "amount", "unitCost", "laborAmount", "total"]);
const PERCENT_FIELDS = new Set(["downPaymentPercent", "retentionPercent"]);
const RATE_FIELDS = new Set(["escalationRate", "laborRate"]); // stored as 0.07, shown as 7%

/** One stored value as text a person reads: pesos, percentages, or the text itself. */
export function formatAuditValue(field, value, t) {
  if (value === null || value === undefined || value === "") return t("audit.empty");
  const n = Number(value);
  const numeric = Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(String(value).trim());
  if (numeric && MONEY_FIELDS.has(field)) return PESO.format(n);
  if (numeric && PERCENT_FIELDS.has(field)) return `${Math.round(n * 100) / 100}%`;
  if (numeric && RATE_FIELDS.has(field)) return `${Math.round(n * 10000) / 100}%`;
  return String(value);
}

function label(prefix, key, t) {
  const full = `${prefix}.${key}`;
  const text = t(full);
  // t() returns the key when a message is missing: show the raw name instead of the message key
  return text === full ? key : text;
}

/**
 * { title, change, reason } for one event.
 *   title   "Unit cost changed"-style sentence for the action
 *   change  "Unit cost: ₱250.00 → ₱275.00", or the new value alone for an add, or "" when there is none
 *   reason  the reason the person typed, or ""
 */
export function describeAuditEvent(event, t) {
  const title = label("audit.action", event.action, t);
  let change = "";
  const hasOld = event.oldValue !== null && event.oldValue !== undefined;
  const hasNew = event.newValue !== null && event.newValue !== undefined;
  if (event.field && (hasOld || hasNew)) {
    const name = label("audit.field", event.field, t);
    change = hasOld && hasNew
      ? `${name}: ${formatAuditValue(event.field, event.oldValue, t)} → ${formatAuditValue(event.field, event.newValue, t)}`
      : `${name}: ${formatAuditValue(event.field, hasNew ? event.newValue : event.oldValue, t)}`;
  } else if (hasNew || hasOld) {
    change = String(hasNew ? event.newValue : event.oldValue);
  }
  return { title, change, reason: event.reason || "" };
}
