import { useCallback, useState } from "react";
import { getProjectAudit } from "../../api/auditApi";
import { AuditTrail } from "./AuditTrail";
import { Field } from "../ui/Field";
import { useLocale } from "../../i18n/LocaleProvider";
import "./AuditTrail.css";

// One project's activity on the project page: who changed its details, BOM, contract, payments, status,
// and when. Same read-only trail as the Activity Log, so nobody has to leave the project to see it.
// Laid out like the other sections of the page (shared .section-head). The GM and the project's own Project Manager see it (the server decides).
const TYPES = ["", "Project", "Bom,BomItem,BomSection", "Contract,Payment", "Expense", "Task"];
const TYPE_LABEL = {
  "": "audit.type_all",
  Project: "audit.type_project",
  "Bom,BomItem,BomSection": "audit.type_bom",
  "Contract,Payment": "audit.type_contract",
  Expense: "audit.type_expense",
  Task: "audit.type_task",
};

// A short list at first so the section stays compact; "Show more" adds the next rows.
const PAGE_SIZE = 8;

export function ProjectActivity({ projectId }) {
  const { t } = useLocale();
  const [entityType, setEntityType] = useState("");
  const load = useCallback(
    (paging) => getProjectAudit(projectId, { ...(entityType ? { entityType } : {}), ...paging }),
    [projectId, entityType]
  );

  return (
    <section className="audit-panel" aria-labelledby="pd-activity-title">
      <div className="section-head">
        <h2 id="pd-activity-title">{t("pd.activity_title")}</h2>
        <span className="section-head-note">{t("pd.activity_sub")}</span>
      </div>
      <div className="audit-panel-filter">
        <Field as="select" label={t("audit.filter_type")} value={entityType} onChange={(e) => setEntityType(e.target.value)}>
          {TYPES.map((v) => <option key={v} value={v}>{t(TYPE_LABEL[v])}</option>)}
        </Field>
      </div>
      <AuditTrail load={load} pageSize={PAGE_SIZE} />
    </section>
  );
}
