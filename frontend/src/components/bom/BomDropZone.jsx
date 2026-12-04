import { useEffect, useRef, useState } from "react";
import { useLocale } from "../../i18n/LocaleProvider";
import "./BomDropZone.css";

// Same limit as the server (backend/src/routes/bom.js, multer fileSize).
const MAX_BYTES = 5 * 1024 * 1024;

const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");

/**
 * A drag-and-drop target for the BOM Excel file, like adding a file in Google
 * Classroom or Teams: drop it on the box, or click the box to browse.
 * It only checks the obvious (one .xlsx, not too big); the server still checks
 * the real contents.
 *
 * onFile(file)     a file that passed the checks
 * onBrowse()       the box was clicked or Enter / Space was pressed
 * onReject(text)   the dropped file was refused, with the reason
 * compact          a slim strip for when a draft is already on the page
 * allowed          the accepted file name pattern (default: .xlsx)
 * text             optional wording for another file type (the contract page uses
 *                  it for Word files): { title, orBrowse, release, replaceTitle,
 *                  busy, onlyType, aria }
 */
export function BomDropZone({ onFile, onBrowse, onReject, busy = false, compact = false, allowed = /\.xlsx$/i, text = {}, wholePage = false }) {
  const { t } = useLocale();
  const [over, setOver] = useState(false);
  const [pageOver, setPageOver] = useState(false); // a file is being dragged anywhere on the page
  const depth = useRef(0); // dragenter/dragleave also fire for child elements
  const pageDepth = useRef(0);
  // The window listeners are added once, so they read the newest handler through a ref.
  const dropRef = useRef(null);

  // A file dropped just outside the box would make the browser open it and leave
  // the page (and any unsaved edits). Stop that while this box is on screen.
  // With wholePage, a drop anywhere on the page counts as a drop on the box.
  useEffect(() => {
    const guard = (event) => {
      if (hasFiles(event)) event.preventDefault();
    };
    window.addEventListener("dragover", guard);
    if (!wholePage) {
      window.addEventListener("drop", guard);
      return () => {
        window.removeEventListener("dragover", guard);
        window.removeEventListener("drop", guard);
      };
    }
    const enter = (event) => {
      if (!hasFiles(event)) return;
      pageDepth.current += 1;
      setPageOver(true);
    };
    const leave = (event) => {
      if (!hasFiles(event)) return;
      pageDepth.current = Math.max(0, pageDepth.current - 1);
      if (pageDepth.current === 0) setPageOver(false);
    };
    const drop = (event) => {
      pageDepth.current = 0;
      setPageOver(false);
      if (!hasFiles(event)) return;
      dropRef.current?.(event); // a drop on the box itself stops at the box and never gets here
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [wholePage]);

  function handleDrop(event) {
    if (!hasFiles(event)) return;
    event.preventDefault(); // never let the browser open the file
    event.stopPropagation(); // the page-wide listener must not handle it a second time
    depth.current = 0;
    pageDepth.current = 0;
    setOver(false);
    setPageOver(false);
    if (busy) return;
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length !== 1) return onReject(t("bom.drop_one_file"));
    const [file] = files;
    if (!allowed.test(file.name)) return onReject(text.onlyType || t("bom.drop_only_xlsx"));
    if (file.size > MAX_BYTES) return onReject(t("bom.drop_too_big"));
    onFile(file);
  }

  dropRef.current = handleDrop;

  function handleKeyDown(event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!busy) onBrowse();
    }
  }

  const highlighted = over || pageOver;

  return (
    <>
    {wholePage && pageOver && !busy && (
      <div className="bom-drop-page" aria-hidden="true">
        <strong>{text.release || t("bom.drop_release")}</strong>
      </div>
    )}
    <div
      className={`bom-drop ${compact ? "bom-drop-compact" : ""} ${highlighted ? "bom-drop-over" : ""} ${busy ? "bom-drop-busy" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={text.aria || t("bom.drop_aria")}
      aria-disabled={busy}
      onClick={() => { if (!busy) onBrowse(); }}
      onKeyDown={handleKeyDown}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={handleDrop}
    >
      <span className="bom-drop-icon" aria-hidden="true">⇪</span>
      <span className="bom-drop-text">
        <strong>
          {busy
            ? text.busy || t("bom.importing")
            : highlighted
              ? text.release || t("bom.drop_release")
              : compact
                ? text.replaceTitle || t("bom.drop_replace_title")
                : text.title || t("bom.drop_title")}
        </strong>
        {!compact && !busy && <span>{text.orBrowse || t("bom.drop_or_browse")}</span>}
      </span>
    </div>
    </>
  );
}
