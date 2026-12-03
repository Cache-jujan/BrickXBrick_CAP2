import LIMITS from "../../utils/inputLimits";
import { useEffect, useRef, useState } from "react";
import { createTicket, listApprovedVendors, listPurchasers, uploadTicketPhoto } from "../../api/ticketsApi";
import { listProjects } from "../../api/projectsApi";
import { getBomItems } from "../../api/bomApi";
import { extractErrorMessage } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { Field } from "../ui/Field";
import { SearchableSelect } from "../ui/SearchableSelect";
import { Button } from "../ui/Button";
import { Banner } from "../ui/Banner";
import { useLocale } from "../../i18n/LocaleProvider";
import { formatAmountInput, parseAmountInput } from "../../utils/amountInput";
import "./TicketForm.css";

// Sentinel value for the BOM-item select when the material isn't in the BOM.
// Not a UUID, so it is never sent to the backend as a bomItemID.
const NOT_IN_BOM = "__not_in_bom__";

// Units offered when the creator picks one (Not-in-BOM Material Request or a
// Work Item). On-BOM Material Requests take the unit from the BOM item instead.
const UNIT_OPTIONS = [
  "pcs", "set", "lot", "unit",
  "kg", "g", "L", "mL",
  "m", "cm", "mm", "sq.m", "cu.m",
  "bag", "box", "roll", "sheet", "pair", "bundle", "gal", "can", "truckload",
];

const MAX_PHOTOS = 3;
const PHOTO_TYPES = ["image/jpeg", "image/png"];
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

const FREE_TEXT_FIELDS = ["subject", "description", "materialType", "notInBomReason"];
const SPECIAL_CHARS = /[<>/\\{}[\]|^`~$;=]/;

const EMPTY_FORM = {
  projectID: "",
  ticketType: "Material Request",
  subject: "",
  description: "",
  materialType: "",
  quantity: "",
  unit: "",
  vendorName: "",
  approvedBudget: "",
  assignedTo: "",
  bomItemID: "",
  notInBomReason: "",
};

// The ticket create form, shared by the standalone CreateTicketPage (Site
// Manager) and the "New ticket" modal on the PM's Ticket Queue. All the role
// logic lives here: a Site Manager raises a request (Pending) with no budget
// and no vendor; a Project Manager creates directly (straight to the
// Purchaser) and sets the vendor and the approved budget. Only the PM gives a
// budget (post-consultation fix, Nov 2026). The caller decides what happens on
// success / cancel.\
//
// onSuccess(ticket, { isPM }), called after the ticket is created.
// onCancel(): called when the user backs out.
export function TicketForm({ onSuccess, onCancel, onClose }) {
  const { user } = useAuth();
  const { t, tv } = useLocale();
  const isPM = user?.role === "Project Manager";
  // After a successful create we show a confirmation step (with "Create
  // another") instead of leaving the caller to close immediately.
  const [created, setCreated] = useState(null);

  const [form, setForm] = useState(EMPTY_FORM);
  const [projects, setProjects] = useState([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState("");
  const [vendors, setVendors] = useState([]);
  // Only the PM picks a vendor, so only the PM loads the list.
  const [vendorsLoading, setVendorsLoading] = useState(isPM);
  const [vendorsError, setVendorsError] = useState("");
  const [purchasers, setPurchasers] = useState([]);
  const [purchasersLoading, setPurchasersLoading] = useState(false);
  const [purchasersError, setPurchasersError] = useState("");
  const [bomItems, setBomItems] = useState([]);
  const [bomItemsLoading, setBomItemsLoading] = useState(false);
  const [bomItemsError, setBomItemsError] = useState("");
  // What is typed in the BOM search box. Only narrows the list shown; it is not
  // part of the form data and is never sent to the server.
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listProjects("Active")
      .then((data) => { if (!cancelled) setProjects(data); })
      .catch((err) => { if (!cancelled) setProjectsError(extractErrorMessage(err, t("errors.load_active_projects"))); })
      .finally(() => { if (!cancelled) setProjectsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once; a language change must not refetch
  }, []);

  useEffect(() => {
    if (!isPM) return undefined;
    let cancelled = false;
    listApprovedVendors()
      .then((data) => { if (!cancelled) setVendors(data); })
      .catch((err) => { if (!cancelled) setVendorsError(extractErrorMessage(err, t("errors.load_vendors"))); })
      .finally(() => { if (!cancelled) setVendorsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per role; a language change must not refetch
  }, [isPM]);

  // A PM must say who buys at creation (the ticket is created already
  // acknowledged), so load the buyers for them: the Purchasers, plus the chosen
  // project's Site Manager (role "Site Manager"), whom the PM can assign a
  // Material Request to directly. Reloads when the project changes.

  useEffect(() => {
    if (!isPM) return undefined;
    let cancelled = false;
    setPurchasersLoading(true);
    setPurchasersError("");
    listPurchasers(form.projectID || undefined)
      .then((data) => {
        if (cancelled) return;
        setPurchasers(data);
        // The buyer picked for another project may not be on this project's list.
        setForm((prev) => (prev.assignedTo && !data.some((p) => p.userid === prev.assignedTo) ? { ...prev, assignedTo: "" } : prev));
      })
      .catch((err) => {
        if (cancelled) return;
        setPurchasers([]);
        setPurchasersError(extractErrorMessage(err, t("errors.load_purchasers")));
      })
      .finally(() => { if (!cancelled) setPurchasersLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the project changes, not on a language change
  }, [isPM, form.projectID]);

  // Load the approved BOM items for the Material Request picker whenever the
  // project (or ticket type) changes. Only Material Requests reference the BOM.
  useEffect(() => {
    if (form.ticketType !== "Material Request" || !form.projectID) {
      setBomItems([]);
      setBomItemsError("");
      setBomItemsLoading(false);
      return undefined;
    }
    let cancelled = false;
    setBomItemsLoading(true);
    setBomItemsError("");
    getBomItems(form.projectID)
      .then((data) => { if (!cancelled) setBomItems(Array.isArray(data?.items) ? data.items : []); })
      .catch((err) => { if (!cancelled) setBomItemsError(extractErrorMessage(err, t("errors.load_bom_items"))); })
      .finally(() => { if (!cancelled) setBomItemsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the project or type changes, not on a language change
  }, [form.projectID, form.ticketType]);

  // Report photos: each pick uploads at once; the form keeps the returned URL and a local
  // preview. Nothing is attached to a ticket until the ticket itself is created.
  const [photos, setPhotos] = useState([]);
  const [photoError, setPhotoError] = useState("");
  const photoInputRef = useRef(null);
  const photoSeq = useRef(0);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.preview)), []);

  async function handlePhotoPick(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = ""; // allow picking the same file again
    setPhotoError("");
    const room = MAX_PHOTOS - photosRef.current.length;
    if (files.length > room) setPhotoError(t("tr.photo_err_limit"));
    for (const file of files.slice(0, Math.max(room, 0))) {
      if (!PHOTO_TYPES.includes(file.type)) { setPhotoError(t("tr.photo_err_type")); continue; }
      if (file.size > PHOTO_MAX_BYTES) { setPhotoError(t("tr.photo_err_size")); continue; }
      photoSeq.current += 1;
      const entry = { id: photoSeq.current, preview: URL.createObjectURL(file), url: null };
      setPhotos((cur) => [...cur, entry]);
      try {
        const { photoUrl } = await uploadTicketPhoto(file);
        setPhotos((cur) => cur.map((p) => (p.id === entry.id ? { ...p, url: photoUrl } : p)));
      } catch (err) {
        URL.revokeObjectURL(entry.preview);
        setPhotos((cur) => cur.filter((p) => p.id !== entry.id));
        setPhotoError(extractErrorMessage(err, t("tr.photo_err_upload")));
      }
    }
  }

  function removePhoto(id) {
    const gone = photosRef.current.find((p) => p.id === id);
    if (gone) URL.revokeObjectURL(gone.preview);
    setPhotos((cur) => cur.filter((p) => p.id !== id));
    setPhotoError("");
  }

  function updateField(key, value) {
    // [CHANGE #1] Reject typed/pasted special characters: keep the old value and show the error under the field.
    if (FREE_TEXT_FIELDS.includes(key) && SPECIAL_CHARS.test(value)) {
      setFieldErrors((prev) => ({ ...prev, [key]: t("tf.err_special_chars") }));
      return;
    }
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      // Changing the project or ticket type invalidates the BOM selection.
      if (key === "projectID" || key === "ticketType") {
        next.bomItemID = "";
        next.notInBomReason = "";
      }
      return next;
    });
    // The search belongs to one project's BOM, so it starts over with the selection.
    setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
    setFormError("");
  }

  function validate() {
    const errors = {};
    if (!form.projectID) errors.projectID = t("tf.err_project");
    if (!form.ticketType) errors.ticketType = t("tf.err_type");
    if (form.ticketType === "Report" && photos.some((p) => !p.url)) errors.photos = t("tr.photo_err_wait");
    if (!form.subject.trim()) errors.subject = t("tf.err_subject");

    const isMaterialReq = form.ticketType === "Material Request";
    const isWorkItem = form.ticketType === "Work Item";
    const notInBom = isMaterialReq && form.bomItemID === NOT_IN_BOM;

    if (isMaterialReq || isWorkItem) {
      if (form.quantity === "" || !Number.isFinite(Number(form.quantity)) || Number(form.quantity) <= 0) {
        errors.quantity = t("tf.err_quantity");
      }
      if (isPM && !form.vendorName.trim()) errors.vendorName = t("tf.err_vendor");
      if (isPM && !form.assignedTo) errors.assignedTo = t("tf.err_buyer");
    }

    // Unit: an on-BOM Material Request takes it from the BOM item, so it's only
    // required when the creator must supply it (Work Item or Not-in-BOM).
    if ((isMaterialReq && notInBom) || isWorkItem) {
      if (!form.unit.trim()) errors.unit = t("tf.err_unit");
    }

    // Work Item keeps a free-text material type.
    if (isWorkItem && !form.materialType.trim()) {
      errors.materialType = t("tf.err_material_type");
    }

    if (isMaterialReq) {
      if (!form.bomItemID) {
        errors.bomItemID = t("tf.err_bom_item");
      }
      if (notInBom) {
        if (!form.materialType.trim()) errors.materialType = t("tf.err_material_type");
        if (!form.notInBomReason.trim()) errors.notInBomReason = t("tf.err_reason");
      }
      // Only the PM gives a budget; a Site Manager's request has none.
      if (isPM && (form.approvedBudget === "" || !Number.isFinite(Number(form.approvedBudget)) || Number(form.approvedBudget) < 0)) {
        errors.approvedBudget = t("tf.err_approved_budget");
      }
    }

    return errors;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setFormError("");

    const errors = validate();
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    const isMaterialReq = form.ticketType === "Material Request";
    const isWorkItem = form.ticketType === "Work Item";
    const notInBom = isMaterialReq && form.bomItemID === NOT_IN_BOM;

    const payload = {
      projectID: form.projectID,
      ticketType: form.ticketType,
      subject: form.subject.trim(),
      description: form.description.trim() || undefined,
    };

    if (isMaterialReq || isWorkItem) {
      payload.quantity = Number(form.quantity);
      if (isPM) {
        payload.vendorName = form.vendorName.trim();
        payload.assignedTo = form.assignedTo; // PM says who buys now: a Purchaser, or the project's Site Manager
      }
      // On-BOM Material Requests derive their unit server-side from the BOM
      // item; only send a unit when the creator picked one.
      if ((isMaterialReq && notInBom) || isWorkItem) payload.unit = form.unit;
    }
    if (isWorkItem) {
      payload.materialType = form.materialType.trim();
    }
    if (form.ticketType === "Report" && photos.length > 0) {
      payload.photoUrls = photos.map((p) => p.url);
    }
    if (isMaterialReq) {
      if (isPM) payload.approvedBudget = Number(form.approvedBudget);
      if (notInBom) {
        payload.notInBom = true;
        payload.notInBomReason = form.notInBomReason.trim();
        payload.materialType = form.materialType.trim();
      } else {
        // materialType is derived from the BOM item on the server.
        payload.bomItemID = form.bomItemID;
      }
    }

    setSubmitting(true);
    try {
      const ticket = await createTicket(payload);
      setCreated(ticket);
      onSuccess?.(ticket, { isPM });
    } catch (err) {
      setFormError(extractErrorMessage(err, t("errors.create_ticket")));
    } finally {
      setSubmitting(false);
    }
  }

  function handleCreateAnother() {
    setForm(EMPTY_FORM);
    setFieldErrors({});
    setFormError("");
    setCreated(null);
  }

  const isMaterialReq = form.ticketType === "Material Request";
  const isWorkItem = form.ticketType === "Work Item";
  const notInBom = isMaterialReq && form.bomItemID === NOT_IN_BOM;
  // An on-BOM item carries its own unit: show it read-only so it's clear the
  // request will use the BOM's unit, not a free choice.
  const selectedBomItem = bomItems.find((it) => it.bomItemId === form.bomItemID);
  const onBomUnit = isMaterialReq && form.bomItemID && !notInBom ? selectedBomItem?.unit : null;
  const needsUnitPicker = (isMaterialReq && notInBom) || isWorkItem;

  // Who the PM can assign to buy: Purchasers, plus the project's Site Manager (either ticket type).
  const projectSiteManagers = purchasers.filter((p) => p.role === "Site Manager");
  const purchaserOptions = purchasers.filter((p) => p.role !== "Site Manager");
  const siteManagerOptions = projectSiteManagers;
  const buyerCount = purchaserOptions.length + siteManagerOptions.length;
  const buyerOption = (p) => ({ value: p.userid, label: `${p.name} (${p.email})` });
  const buyerPlaceholder = purchasersLoading ? t("tf.loading_buyers") : buyerCount ? t("tf.select_buyer") : t("tf.no_buyers");
  // After a PM create: was it handed to the Site Manager to buy (the confirmation says so)?
  const createdForSiteManager = Boolean(created && projectSiteManagers.some((p) => p.userid === created.assignedto));

  // Options for the type-to-filter BOM picker. Grouped by section; "Not in the
  // BOM" is pinned so it stays reachable whatever was typed. The unit and the
  // payload still come from the full list (selectedBomItem above).
  const bomOptions = [
    { value: "", label: !form.projectID ? t("tf.select_project_first") : bomItemsLoading ? t("tf.loading_bom") : t("tf.select_bom"), pinned: true },
    ...bomItems.map((it) => ({ value: it.bomItemId, label: `${it.description} (${it.unit})`, group: it.section || "Other", searchText: it.unit })),
    { value: NOT_IN_BOM, label: t("tf.not_in_bom"), pinned: true },
  ];

  if (created) {
    return (
      <div className="ticket-form-success">
        <span className="ticket-form-success-check" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </span>
        <h3 className="ticket-form-success-title">{t("tf.created_title")}</h3>
        <p className="ticket-form-success-text">
          {t(isPM ? (createdForSiteManager ? "tf.created_pm_sm" : "tf.created_pm") : "tf.created_sm", { subject: created.subject })}
        </p>
        <div className="ticket-form-success-actions">
          <Button type="button" variant="secondary" onClick={handleCreateAnother}>
            {t("tf.create_another")}
          </Button>
          <Button type="button" onClick={() => (onClose || onCancel)?.()}>
            {t("common.done")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="ticket-form" onSubmit={handleSubmit} noValidate>
      {projectsError && <Banner tone="error" title={projectsError} />}
      {isPM && vendorsError && <Banner tone="error" title={vendorsError} />}
      {isPM && purchasersError && <Banner tone="error" title={purchasersError} />}

      <div className="ticket-form-cols">
      <div className="ticket-form-main">
      <SearchableSelect
        label={t("nav.project")}
        required
        value={form.projectID}
        error={fieldErrors.projectID}
        disabled={projectsLoading || projects.length === 0}
        onChange={(v) => updateField("projectID", v)}
        options={[
          { value: "", label: projectsLoading ? t("common.loading") : t("tf.select_project"), pinned: true },
          ...projects.map((project) => ({ value: project.projectid, label: project.name })),
        ]}
        placeholder={projectsLoading ? t("common.loading") : t("tf.select_project")}
        searchPlaceholder={t("ss.search_ph")}
        noMatchText={t("ss.no_match", { query: "{query}" })}
      />

      <Field
        label={t("tf.ticket_type")}
        as="select"
        required
        value={form.ticketType}
        error={fieldErrors.ticketType}
        onChange={(e) => updateField("ticketType", e.target.value)}
      >
        <option value="Material Request">{tv("tickettype", "Material Request")}</option>
        <option value="Work Item">{tv("tickettype", "Work Item")}</option>
        {!isPM && <option value="Report">{tv("tickettype", "Report")}</option>}
      </Field>

      <Field
        label={t("tf.subject")}
        required
        placeholder={t("tf.subject_ph")}
        value={form.subject}
        maxLength={LIMITS.ticketSubject}
        error={fieldErrors.subject}
        onChange={(e) => updateField("subject", e.target.value)}
      />

      <Field
        label={t("tf.description")}
        as="textarea"
        placeholder={t("tf.description_ph")}
        value={form.description}
        maxLength={LIMITS.description}
        error={fieldErrors.description /* [CHANGE #1] show the special-character error */}
        onChange={(e) => updateField("description", e.target.value)}
      />

      {form.ticketType === "Report" && (
        <div className="ticket-form-photos">
          <span className="field-label">{t("tr.photos_label")}</span>
          <ul className="ticket-form-photo-list">
            {photos.map((p) => (
              <li key={p.id} className="ticket-form-photo">
                <img src={p.preview} alt="" className={p.url ? "" : "is-uploading"} />
                <button type="button" className="ticket-form-photo-remove" aria-label={t("tr.photo_remove")} onClick={() => removePhoto(p.id)}>×</button>
              </li>
            ))}
          </ul>
          <input ref={photoInputRef} type="file" accept="image/jpeg,image/png" multiple onChange={handlePhotoPick} hidden />
          {photos.length < MAX_PHOTOS && (
            <Button type="button" variant="secondary" onClick={() => photoInputRef.current?.click()} disabled={submitting}>{t("tr.photo_add")}</Button>
          )}
          {(photoError || fieldErrors.photos) && <p className="field-error" role="alert">{photoError || fieldErrors.photos}</p>}
        </div>
      )}

      </div>

      {(isMaterialReq || isWorkItem) && (
        <div className="create-ticket-procurement">
          <p className="create-ticket-section-label">{t("tf.procurement")}</p>

          {isMaterialReq && (
            <>
              <SearchableSelect
                label={t("tf.bom_item")}
                required
                value={form.bomItemID}
                error={fieldErrors.bomItemID}
                disabled={!form.projectID || bomItemsLoading}
                onChange={(v) => updateField("bomItemID", v)}
                options={bomOptions}
                placeholder={bomOptions[0].label}
                searchPlaceholder={t("tf.bom_search_ph")}
                noMatchText={t("tf.bom_no_match", { query: "{query}" })}
              />

              {bomItemsError && <Banner tone="error" title={bomItemsError} />}
              {!bomItemsLoading && form.projectID && bomItems.length === 0 && !bomItemsError && (
                <p role="status">
                  {t("tf.no_bom_items")}
                </p>
              )}

              {notInBom && (
                <>
                  <Field
                    label={t("tf.material_type")}
                    required
                    placeholder={t("tf.material_type_ph_light")}
                    value={form.materialType}
                    maxLength={LIMITS.materialType}
                    error={fieldErrors.materialType}
                    onChange={(e) => updateField("materialType", e.target.value)}
                  />
                  <Field
                    label={t("tf.not_in_bom_reason")}
                    as="textarea"
                    required
                    placeholder={t("tf.not_in_bom_reason_ph")}
                    value={form.notInBomReason}
                    maxLength={LIMITS.reason}
                    error={fieldErrors.notInBomReason}
                    onChange={(e) => updateField("notInBomReason", e.target.value)}
                  />
                </>
              )}
            </>
          )}

          {isWorkItem && (
            <Field
              label={t("tf.material_type")}
              required
              placeholder={t("tf.material_type_ph_cement")}
              value={form.materialType}
                    maxLength={LIMITS.materialType}
              error={fieldErrors.materialType}
              onChange={(e) => updateField("materialType", e.target.value)}
            />
          )}

          <div className="ticket-form-qty-row">
            <Field
              label={t("bom.aria_quantity")}
              required
              type="number"
              min="0.01"
              step="0.01"
              max={LIMITS.quantityMax}
              placeholder="0"
              value={form.quantity}
              error={fieldErrors.quantity}
              onChange={(e) => updateField("quantity", e.target.value)}
            />
            {needsUnitPicker ? (
              <Field
                label={t("bom.col_unit")}
                as="select"
                required
                value={form.unit}
                error={fieldErrors.unit}
                onChange={(e) => updateField("unit", e.target.value)}
              >
                <option value="">{t("tf.select_unit")}</option>
                {UNIT_OPTIONS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </Field>
            ) : (
              <Field
                label={t("bom.col_unit")}
                value={onBomUnit || ""}
                placeholder={t("tf.unit_from_bom")}
                readOnly
                disabled
              />
            )}
          </div>

          {/* Vendor and budget are the PM's call; a Site Manager's request has neither. */}
          {isPM && (
            <>
              <SearchableSelect
                label={t("tf.preferred_vendor")}
                required
                value={form.vendorName}
                error={fieldErrors.vendorName}
                disabled={vendorsLoading || vendors.length === 0}
                onChange={(v) => updateField("vendorName", v)}
                options={[
                  { value: "", label: vendorsLoading ? t("tf.loading_vendors") : vendors.length ? t("tf.select_vendor") : t("tf.no_vendors"), pinned: true },
                  ...vendors.map((vendor) => ({ value: vendor.vendorName, label: vendor.vendorName })),
                ]}
                placeholder={vendorsLoading ? t("tf.loading_vendors") : vendors.length ? t("tf.select_vendor") : t("tf.no_vendors")}
                searchPlaceholder={t("ss.search_ph")}
                noMatchText={t("ss.no_match", { query: "{query}" })}
              />
              {!vendorsLoading && vendors.length === 0 && !vendorsError && (
                <p role="status">{t("tf.no_vendors_help")}</p>
              )}
            </>
          )}

          {isPM && (
            <SearchableSelect
              label={t("tf.assign_buyer")}
              required
              value={form.assignedTo}
              error={fieldErrors.assignedTo}
              disabled={purchasersLoading || buyerCount === 0}
              onChange={(v) => updateField("assignedTo", v)}
              options={[
                { value: "", label: buyerPlaceholder, pinned: true },
                ...purchaserOptions.map((p) => ({ ...buyerOption(p), group: siteManagerOptions.length ? t("tf.buyer_group_purchasers") : undefined })),
                ...siteManagerOptions.map((p) => ({ ...buyerOption(p), group: t("tf.buyer_group_sm") })),
              ]}
              placeholder={buyerPlaceholder}
              searchPlaceholder={t("ss.search_ph")}
              noMatchText={t("ss.no_match", { query: "{query}" })}
            />
          )}

          {isMaterialReq && isPM && (
            // Text box so the amount shows thousands commas; the form keeps the plain number.
            <Field
              label={t("tf.approved_budget")}
              required
              inputMode="decimal"
              placeholder="0.00"
              value={formatAmountInput(form.approvedBudget)}
              maxLength={16}
              error={fieldErrors.approvedBudget}
              onChange={(e) => updateField("approvedBudget", parseAmountInput(e.target.value))}
            />
          )}
        </div>
      )}
      </div>

      {formError && <Banner tone="error" title={formError} />}

      <div className="create-ticket-actions">
        <Button type="button" variant="secondary" onClick={() => onCancel?.()} disabled={submitting}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={submitting || projectsLoading || projects.length === 0}>
          {submitting ? t("common.submitting") : isPM ? t("tf.create_assign") : t("tf.submit_ticket")}
        </Button>
      </div>
    </form>
  );
}