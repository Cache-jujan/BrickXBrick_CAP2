// fileSafety.test.js: uploads that look like a photo or a PDF but carry something else are refused
// or cleaned before they are stored.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { PDFDocument, PDFName, PDFString } = require("pdf-lib");
const { inspectUpload, sniffType } = require("../src/lib/fileSafety");

const JPG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDAooor5g/QT//Z",
  "base64"
);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4XmM8YSPCgA0wYRVlYBikEgDgTAEo+QvcRAAAAABJRU5ErkJggg==", "base64");
const WEBP = Buffer.from("UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoIAAgAAUAmJaACdLoB+AADsAD+7tPf/mwK5rn3+//bQ/rQ/rQ/6UAA", "base64");

const PAYLOAD = Buffer.from("<script>alert(document.cookie)</script>");
const IMAGES = ["image/jpeg", "image/png", "image/webp"];
const PHOTOS = ["image/jpeg", "image/png"];
const DOCS = ["application/pdf", "image/jpeg", "image/png"];

const rejects = (promise, pattern) => assert.rejects(promise, (err) => err.status === 400 && (!pattern || pattern.test(err.message)));

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  let c = 0xffffffff;
  for (const byte of body) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, body, crc]);
}

async function cleanPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return doc;
}

test("clean photos pass and come back as the same type", async () => {
  for (const [buf, type] of [[JPG, "image/jpeg"], [PNG, "image/png"], [WEBP, "image/webp"]]) {
    const out = await inspectUpload(buf, type, IMAGES);
    assert.equal(out.mimetype, type);
    assert.equal(sniffType(out.buffer), type);
  }
});

test("data hidden behind a JPEG is cut off", async () => {
  const out = await inspectUpload(Buffer.concat([JPG, PAYLOAD]), "image/jpeg", PHOTOS);
  assert.equal(out.buffer.includes(PAYLOAD), false);
  assert.deepEqual(out.buffer.subarray(-2), Buffer.from([0xff, 0xd9]));
});

test("a comment block inside a JPEG is dropped", async () => {
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, PAYLOAD.length + 2]), PAYLOAD]);
  const sneaky = Buffer.concat([JPG.subarray(0, 2), com, JPG.subarray(2)]);
  assert.equal(sneaky.includes(PAYLOAD), true);
  const out = await inspectUpload(sneaky, "image/jpeg", PHOTOS);
  assert.equal(out.buffer.includes(PAYLOAD), false);
});

test("data behind a PNG, and text chunks inside it, are removed", async () => {
  const text = pngChunk("tEXt", Buffer.concat([Buffer.from("note\0"), PAYLOAD]));
  const iend = PNG.length - 12;
  const sneaky = Buffer.concat([PNG.subarray(0, iend), text, PNG.subarray(iend), PAYLOAD]);
  const out = await inspectUpload(sneaky, "image/png", PHOTOS);
  assert.equal(out.buffer.includes(PAYLOAD), false);
  assert.deepEqual(out.buffer, PNG);
});

test("a PNG with a damaged chunk is refused", async () => {
  const bad = Buffer.from(PNG);
  bad[40] ^= 0xff;
  await rejects(inspectUpload(bad, "image/png", PHOTOS), /not a valid image/);
});

test("data behind a WebP is cut off", async () => {
  const out = await inspectUpload(Buffer.concat([WEBP, PAYLOAD]), "image/webp", IMAGES);
  assert.deepEqual(out.buffer, WEBP);
});

test("a truncated or empty image is refused", async () => {
  await rejects(inspectUpload(JPG.subarray(0, 200), "image/jpeg", PHOTOS), /not a valid image/);
  await rejects(inspectUpload(PNG.subarray(0, 40), "image/png", PHOTOS), /not a valid image/);
  await rejects(inspectUpload(Buffer.alloc(0), "image/png", PHOTOS), /empty/);
});

test("HTML, scripts and zips are refused whatever the upload says they are", async () => {
  const html = Buffer.from("<html><body>%PDF-1.4 <script>alert(1)</script></body></html>");
  await rejects(inspectUpload(html, "application/pdf", DOCS), /not a real/);
  await rejects(inspectUpload(html, "image/jpeg", PHOTOS), /not a real/);
  await rejects(inspectUpload(Buffer.from("PK\u0003\u0004 not really a photo"), "image/png", PHOTOS), /not a real/);
  await rejects(inspectUpload(Buffer.from("MZ\x90\x00 binary program here"), "image/jpeg", PHOTOS), /not a real/);
});

test("the bytes must match the type the upload claims, and the type must be allowed", async () => {
  await rejects(inspectUpload(PNG, "image/jpeg", PHOTOS), /not a real/);
  await rejects(inspectUpload(WEBP, "image/webp", PHOTOS), /not a real/); // webp not allowed here
  const pdf = Buffer.from(await (await cleanPdf()).save());
  await rejects(inspectUpload(pdf, "application/pdf", PHOTOS), /not a real/);
});

test("a clean PDF passes", async () => {
  const pdf = Buffer.from(await (await cleanPdf()).save());
  const out = await inspectUpload(pdf, "application/pdf", DOCS);
  assert.equal(out.mimetype, "application/pdf");
  assert.equal(out.pages, 1);
});

test("a PDF that does not start with %PDF- is refused, even if the marker is further in", async () => {
  const pdf = Buffer.from(await (await cleanPdf()).save());
  await rejects(inspectUpload(Buffer.concat([Buffer.from("GIF89a<script>x</script>\n"), pdf]), "application/pdf", DOCS), /not a real/);
});

async function pdfWith(mutate, useObjectStreams) {
  const doc = await cleanPdf();
  mutate(doc);
  return Buffer.from(await doc.save({ useObjectStreams }));
}

const addJavaScript = (doc) => {
  const action = doc.context.obj({ S: "JavaScript", JS: PDFString.of("app.alert('x')") });
  doc.catalog.set(PDFName.of("OpenAction"), doc.context.register(action));
};

test("a PDF with JavaScript or an auto-run action is refused, plain or packed in an object stream", async () => {
  for (const packed of [false, true]) {
    await rejects(inspectUpload(await pdfWith(addJavaScript, packed), "application/pdf", DOCS), /scripts, embedded files or auto-run/);
  }
});

test("a PDF with JavaScript on a page action is refused", async () => {
  const buf = await pdfWith((doc) => {
    const page = doc.getPage(0);
    page.node.set(PDFName.of("AA"), doc.context.obj({ O: doc.context.obj({ S: "JavaScript", JS: PDFString.of("x") }) }));
  }, true);
  await rejects(inspectUpload(buf, "application/pdf", DOCS), /scripts, embedded files or auto-run/);
});

test("a PDF with a hidden file attached is refused", async () => {
  const doc = await cleanPdf();
  await doc.attach(Buffer.from("MZ evil"), "invoice.exe", { mimeType: "application/octet-stream" });
  await rejects(inspectUpload(Buffer.from(await doc.save()), "application/pdf", DOCS), /scripts, embedded files or auto-run/);
});

test("a PDF that spells the name with escapes (/Java#53cript) is still refused", async () => {
  const pdf = Buffer.from(await (await cleanPdf()).save());
  const text = pdf.toString("latin1").replace("%%EOF", "") + "\n1 0 obj << /S /Java#53cript /JS (x) >> endobj\n%%EOF\n";
  await rejects(inspectUpload(Buffer.from(text, "latin1"), "application/pdf", DOCS), /scripts, embedded files or auto-run/);
});

test("a PDF holding a scanned photo (big binary stream) is not mistaken for active content", async () => {
  const doc = await cleanPdf();
  const noisy = Buffer.concat([crypto.randomBytes(400000), Buffer.from("/JS /OpenAction /Launch ")]);
  const stream = doc.context.stream(noisy, { Type: "XObject", Subtype: "Image", Width: 100, Height: 100 });
  doc.context.register(stream);
  const out = await inspectUpload(Buffer.from(await doc.save()), "application/pdf", DOCS);
  assert.equal(out.mimetype, "application/pdf");
});

test("an ordinary PDF that opens on page 1 (/OpenAction with a page destination) is accepted", async () => {
  const buf = await pdfWith((doc) => {
    doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj([doc.getPage(0).ref, PDFName.of("XYZ"), null, null, 0]));
  }, true);
  const out = await inspectUpload(buf, "application/pdf", DOCS);
  assert.equal(out.pages, 1);
});

test("a damaged PDF is refused", async () => {
  const pdf = Buffer.from(await (await cleanPdf()).save());
  await rejects(inspectUpload(pdf.subarray(0, 60), "application/pdf", DOCS), /incomplete|can't be read/);
});
