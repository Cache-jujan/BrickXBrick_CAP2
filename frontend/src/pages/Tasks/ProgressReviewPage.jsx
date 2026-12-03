import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { bulkAcknowledgeSubmissions, listEscalatedReviews, listProgressSubmissions, reviewProgressSubmission } from "../../api/taskProgressApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { Badge } from "../../components/ui/Badge";
import { Banner } from "../../components/ui/Banner";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { useToast } from "../../components/ui/Toast";
import { useLocale } from "../../i18n/LocaleProvider";
import "./ProgressReviewPage.css";

const DATETIME_OPTIONS = { dateStyle: "medium", timeStyle: "short" };

// Common reasons a PM sends a photo back. "Other" opens a text box. The chosen
// text is what the Site Manager sees on their phone.
const FLAG_REASONS = [
  "review.reason_blurry",
  "review.reason_unfinished",
  "review.reason_incomplete",
  "review.reason_wrong",
  "review.reason_quality",
];
const OTHER = "__other__";
const MAX_BULK = 50; // keep in step with MAX_BULK in backend/src/lib/taskReview.js

// The reasons the Project Manager gave on an escalated task's earlier flags (newest first).
function FlagHistory({ reasons }) {
  const { t } = useLocale();
  const list = Array.isArray(reasons) ? reasons.filter(Boolean) : [];
  if (list.length === 0) return null;
  return (
    <div className="progress-review-note">
      <strong>{t("review.earlier_flags")}</strong>
      <ol className="progress-review-flag-list">
        {list.map((reason, i) => <li key={i}>{reason}</li>)}
      </ol>
    </div>
  );
}

export function ProgressReviewPage() {
  const { t, formatDate } = useLocale();
  const toast = useToast();
  const { user } = useAuth();
  // The General Manager sees only tasks escalated after 3 flags; the PM sees the whole queue.
  const isGM = user?.role === "General Manager";
  // PM bulk acknowledge: the selected log ids, and the submissions the last bulk run skipped.
  const [selected, setSelected] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkSkipped, setBulkSkipped] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Per submission: { choice, other } from the reason dropdown.
  const [reasonById, setReasonById] = useState({});
  // Submissions where Flag was pressed without a reason: outlined in red.
  const [missingReasonId, setMissingReasonId] = useState(null);
  const [submittingId, setSubmittingId] = useState(null);
  // Why the last Accept/Flag on a card didn't go through: { id, message }.
  // Shown on that card, where the PM clicked, not in the banner at the top.
  const [cardError, setCardError] = useState(null);
  // Deep-link from the dashboard "Needs your attention" panel: ?focus=<logId>
  // scrolls to that submission's card and highlights it briefly.
  const [searchParams] = useSearchParams();
  const focusId = searchParams.get("focus");
  const [highlightId, setHighlightId] = useState(null);

  async function loadQueue() {
    setLoading(true);
    setError("");
    try {
      setSubmissions(await (isGM ? listEscalatedReviews() : listProgressSubmissions()));
      setSelected(new Set());
    } catch (err) {
      setError(extractErrorMessage(err, t("errors.load_review_queue")));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once; a language change must not refetch
  }, []);

  useEffect(() => {
    if (!focusId || loading) return undefined;
    if (!submissions.some((s) => String(s.logid) === String(focusId))) return undefined;
    const raf = requestAnimationFrame(() => {
      const el = document.getElementById(`submission-${focusId}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    setHighlightId(focusId);
    const timer = setTimeout(() => setHighlightId(null), 2500);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
  }, [focusId, loading, submissions]);

  async function handleReview(submission, decision) {
    const picked = reasonById[submission.logid] || {};
    const reason = picked.choice === OTHER ? (picked.other || "").trim() : (picked.choice ? t(picked.choice) : "");
    if (decision === "Flag" && !reason) {
      setMissingReasonId(submission.logid);
      setCardError({
        id: submission.logid,
        message: picked.choice === OTHER ? t("review.err_other") : t("review.err_choose"),
      });
      return;
    }
    setMissingReasonId(null);

    setSubmittingId(submission.logid);
    setCardError(null);
    try {
      await reviewProgressSubmission(submission.logid, decision, reason);
      setSubmissions((current) => current.filter((item) => item.logid !== submission.logid));
      setSelected((current) => {
        const next = new Set(current);
        next.delete(submission.logid);
        return next;
      });
      toast.success(
        decision === "Flag"
          ? t("review.toast_flagged", { name: submission.taskname })
          : t("review.toast_accepted", { name: submission.taskname })
      );
    } catch (err) {
      setCardError({ id: submission.logid, message: extractErrorMessage(err, t("errors.review_failed")) });
    } finally {
      setSubmittingId(null);
    }
  }

  // Submissions the PM can accept in bulk: every card on the PM's queue.
  const selectable = isGM ? [] : submissions.map((s) => s.logid);
  const allSelected = selectable.length > 0 && selectable.slice(0, MAX_BULK).every((id) => selected.has(id));

  function toggleSelected(logId) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(logId)) next.delete(logId);
      else if (next.size < MAX_BULK) next.add(logId);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(selectable.slice(0, MAX_BULK)));
  }

  async function handleBulkAcknowledge() {
    if (selected.size === 0 || bulkBusy) return;
    setBulkBusy(true);
    setBulkSkipped([]);
    try {
      const { acknowledged, skipped } = await bulkAcknowledgeSubmissions([...selected]);
      const nameOf = (id) => submissions.find((s) => s.logid === id)?.taskname || id;
      setBulkSkipped(skipped.map((item) => ({ ...item, name: nameOf(item.id) })));
      if (acknowledged.length > 0) toast.success(t("review.bulk_done", { count: acknowledged.length }));
      await loadQueue();
    } catch (err) {
      setError(extractErrorMessage(err, t("errors.review_failed")));
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="progress-review">
      <div className="progress-review-header">
        <div>
          <h1>{isGM ? t("review.escalated_title") : t("review.title")}</h1>
          <p className="progress-review-subtitle">{isGM ? t("review.escalated_subtitle") : t("review.subtitle")}</p>
        </div>
        <Button variant="secondary" type="button" onClick={loadQueue} disabled={loading}>
          {t("review.refresh")}
        </Button>
      </div>

      {error && <Banner tone="error" title={error} />}
      {bulkSkipped.length > 0 && (
        <Banner
          tone="warning"
          title={t("review.bulk_skipped", { count: bulkSkipped.length })}
        >
          <ul className="progress-review-skipped">
            {bulkSkipped.map((item) => <li key={item.id}>{item.name}: {item.reason}</li>)}
          </ul>
        </Banner>
      )}
      {loading && <p className="progress-review-loading">{t("review.loading")}</p>}
      {!loading && submissions.length === 0 && (
        <Card className="progress-review-empty">
          <h2>{isGM ? t("review.escalated_clear_title") : t("review.clear_title")}</h2>
          <p>{isGM ? t("review.escalated_clear_body") : t("review.clear_body")}</p>
        </Card>
      )}

      {!loading && !isGM && submissions.length > 0 && (
        <div className="progress-review-bulk">
          <label className="progress-review-select-all">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} disabled={bulkBusy} />
            {t("review.select_all")}
          </label>
          <Button type="button" variant="secondary" onClick={handleBulkAcknowledge} disabled={selected.size === 0 || bulkBusy}>
            {bulkBusy ? t("common.saving") : t("review.acknowledge_selected", { count: selected.size })}
          </Button>
          <span className="progress-review-bulk-note">{t("review.bulk_note", { max: MAX_BULK })}</span>
        </div>
      )}

      {!loading && submissions.length > 0 && (
        <div className="progress-review-list">
          {submissions.map((submission) => {
            // GM view: a task can be escalated with nothing pending (the Site Manager hasn't resubmitted).
            if (isGM && !submission.logid) {
              return (
                <Card key={submission.taskid} className="progress-review-card">
                  <h2>{submission.taskname}</h2>
                  <p className="progress-review-context">{submission.projectname} &middot; {submission.milestonename}</p>
                  <FlagHistory reasons={submission.flagreasons} />
                  <p className="progress-review-no-photo">{t("review.waiting_resubmit")}</p>
                </Card>
              );
            }
            const escalated = Boolean(submission.reviewescalatedat);
            const isSubmitting = submittingId === submission.logid;
            const picked = reasonById[submission.logid] || {};
            const setPicked = (patch) => {
              // Choosing or typing a reason is the fix, so this card's error goes away.
              setCardError((current) => (current?.id === submission.logid ? null : current));
              setReasonById((current) => ({ ...current, [submission.logid]: { ...picked, ...patch } }));
            };
            return (
              <Card
                key={submission.logid}
                id={`submission-${submission.logid}`}
                className={"progress-review-card" + (String(submission.logid) === String(highlightId) ? " progress-review-card-focus" : "")}
              >
                <div className="progress-review-card-top">
                  {!isGM && (
                    <input
                      type="checkbox"
                      className="progress-review-check"
                      aria-label={t("review.select_one", { name: submission.taskname })}
                      checked={selected.has(submission.logid)}
                      onChange={() => toggleSelected(submission.logid)}
                      disabled={bulkBusy || (!selected.has(submission.logid) && selected.size >= MAX_BULK)}
                    />
                  )}
                  <div>
                    <div className="progress-review-meta">
                      <Badge status={submission.reviewstatus} />
                      <span>{t("review.submitted", { date: formatDate(submission.createdat, DATETIME_OPTIONS) })}</span>
                    </div>
                    <h2>{submission.taskname}</h2>
                    <p className="progress-review-context">
                      {submission.projectname} &middot; {submission.milestonename}
                    </p>
                  </div>
                </div>

                {isGM && <FlagHistory reasons={submission.flagreasons} />}

                {submission.photoevidenceurl ? (
                  <a href={submission.photoevidenceurl} target="_blank" rel="noreferrer" className="progress-review-photo-link">
                    <img src={submission.photoevidenceurl} alt={t("review.evidence_alt", { name: submission.taskname })} className="progress-review-photo" />
                    <span>{t("review.open_photo")}</span>
                  </a>
                ) : (
                  <p className="progress-review-no-photo">{t("review.no_photo")}</p>
                )}

                {submission.note && (
                  <div className="progress-review-note">
                    <strong>{t("review.sm_note")}</strong>
                    <p>{submission.note}</p>
                  </div>
                )}

                {cardError?.id === submission.logid && (
                  <p className="progress-review-card-error" role="alert">{cardError.message}</p>
                )}
                <div className="progress-review-actions">
                  <Button type="button" variant="secondary" onClick={() => handleReview(submission, "Acknowledge")} disabled={isSubmitting}>
                    {isSubmitting ? t("common.saving") : t("review.acknowledge")}
                  </Button>
                  {!isGM && escalated ? (
                    <p className="progress-review-escalated">{t("review.escalated_to_gm")}</p>
                  ) : (
                  <div className="progress-review-flag">
                    <select
                      aria-label={t("review.flag_aria")}
                      className={missingReasonId === submission.logid && !picked.choice ? "progress-review-invalid" : undefined}
                      value={picked.choice || ""}
                      onChange={(event) => setPicked({ choice: event.target.value })}
                      disabled={isSubmitting}
                    >
                      <option value="">{t("review.flag_placeholder")}</option>
                      {FLAG_REASONS.map((key) => (
                        <option key={key} value={key}>{t(key)}</option>
                      ))}
                      <option value={OTHER}>{t("review.other")}</option>
                    </select>
                    {picked.choice === OTHER && (
                      <input
                        type="text"
                        placeholder={t("review.type_reason")}
                        aria-label={t("review.other_aria")}
                        className={missingReasonId === submission.logid && !(picked.other || "").trim() ? "progress-review-invalid" : undefined}
                        value={picked.other || ""}
                        onChange={(event) => setPicked({ other: event.target.value })}
                        disabled={isSubmitting}
                        autoFocus
                      />
                    )}
                    <Button variant="danger" type="button" onClick={() => handleReview(submission, "Flag")} disabled={isSubmitting}>
                      {t("review.flag")}
                    </Button>
                  </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}