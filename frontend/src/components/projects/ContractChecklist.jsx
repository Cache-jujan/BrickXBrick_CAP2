import { useLocale } from "../../i18n/LocaleProvider";
import "./ContractChecklist.css";

const PESO = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2 });

// field key -> its label in the contract form
const LABEL = {
  contractDate: "contract.date",
  ownerName: "contract.owner",
  contractorName: "contract.contractor",
  contractAmount: "contract.amount",
  downPaymentPercent: "contract.down_pct",
  retentionPercent: "contract.retention_pct",
  durationWorkingDays: "contract.duration",
  warrantyMonths: "contract.warranty",
};

// Numbers in a message are shown as pesos where they are money.
const MONEY_VALUES = new Set(["words", "figure", "written", "expected"]);
function messageValues(values = {}) {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, MONEY_VALUES.has(k) && Number.isFinite(Number(v)) ? PESO.format(Number(v)) : v]));
}

/**
 * C8: after a contract is read, one line per field: found and consistent, not found, or something
 * that does not add up. `checks` comes from the server (backend/src/lib/contractCheck.js).
 */
export function ContractChecklist({ checks }) {
  const { t } = useLocale();
  if (!Array.isArray(checks) || checks.length === 0) return null;
  const okCount = checks.filter((c) => c.status === "ok").length;
  const needsLook = checks.some((c) => c.status !== "ok");

  return (
    <section className={`contract-checklist ${needsLook ? "contract-checklist-attention" : ""}`} aria-labelledby="contract-checklist-title">
      <h2 id="contract-checklist-title" className="bom-checks-title">{t("contract.checklist_title")}</h2>
      <p className="contract-checklist-summary">{t("contract.checklist_summary", { ok: okCount, total: checks.length })}</p>
      <ul className="contract-checklist-list">
        {checks.map((c) => (
          <li key={c.key} className={`contract-check contract-check-${c.status}`}>
            <span className="contract-check-mark" aria-hidden="true">{c.status === "ok" ? "✓" : c.status === "warning" ? "!" : "–"}</span>
            <span className="contract-check-text">
              <strong>{t(LABEL[c.key] || c.key)}</strong>
              <span className="contract-check-state">
                {c.status === "ok"
                  ? t("contract.check_ok")
                  : t(`contract.check.${c.code}`, messageValues(c.values))}
                {c.status === "missing" && c.required && <> {t("contract.check_required")}</>}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
