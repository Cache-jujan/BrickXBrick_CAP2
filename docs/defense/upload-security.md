# Upload security: what the system checks on every file

Every file that enters the system (task photos, receipts, avatars, payment proofs, planning documents, check-in and ticket photos) goes through one gate, `backend/src/lib/fileSafety.js`. Office files (BOM .xlsx, contract .docx) go through `lib/zipGuard.js`.

## What the gate does
| Check | Why |
| --- | --- |
| The file's own bytes decide its type, not the name or the browser's claim | A renamed HTML, script or zip file is refused |
| Only listed types are accepted per feature (JPEG, PNG, WebP, PDF) | No SVG, HTML, executables or archives |
| JPEG / PNG / WebP are read segment by segment; broken files are refused | A damaged or crafted image is not stored |
| Anything after the end of an image is cut off; comment, text and unknown metadata blocks are dropped | A payload hidden behind or inside a picture is not stored |
| A PDF must start with `%PDF-` at byte 0 and be readable | A file that only contains the marker somewhere inside is refused |
| A PDF with JavaScript, Launch, GoToR, SubmitForm, embedded files or rich media is refused (including ones hidden in compressed object streams or written with `#` escapes) | The panel's "inject something in a PDF" |
| Password-protected PDFs are refused | They cannot be inspected |
| Size caps per route, one file per request | Cost and memory protection |
| The stored copy is the cleaned copy; the content type comes from the bytes | The saved file is exactly what was checked |
| Stored in a private bucket; people only get signed links that expire after 1 hour | A leaked link stops working |

## Demo for the panel
1. Rename a text or HTML file to `.pdf` or `.jpg` and upload it as a receipt or proof: refused, "not a real ... file".
2. Build a PDF that runs JavaScript when opened (the test `fileSafety.test.js` creates one) and upload it: refused, "contains scripts, embedded files or auto-run actions".
3. Append `<script>...</script>` to a JPEG and upload it: accepted, but the stored copy ends at the picture; the script is gone.
4. A normal phone photo and a normal PDF receipt still upload.

## Not covered (be honest about it)
- A picture that looks like a receipt but is fake or edited. That is the job of F9 screening, Project Manager review and blockchain anchoring, not of file checks.
- Virus scanning with a malware engine (for example ClamAV). Recommended for production hosting; the gate above removes scripts and hidden data but is not an antivirus.
- Re-encoding every image (strips everything but costs a native image library). Listed under Recommendations.
