// zipGuard.js: checks on a zip-based upload (.xlsx, .docx) before anything reads it.
//
// 1. Size. The upload limit (5 MB) is on the compressed file, and a "zip bomb" can be a few KB
//    that unpacks to gigabytes. exceljs unpacks the whole workbook in memory, so the sizes the
//    zip declares are checked first. Reads only the zip's directory; nothing is unpacked.
//
// 2. Active content. What people call "a script inside a docx" is really a macro project
//    (vbaProject.bin), ActiveX controls, embedded OLE objects, links to other workbooks, or a
//    Word template fetched from the internet when the file opens. The server never opens these
//    files in Word or Excel, so none of that could run here, but a file carrying any of it is
//    refused outright: nothing unsafe is accepted, stored or passed on.

const zlib = require("zlib");

const MAX_ENTRIES = 2000;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const MAX_ENTRY_BYTES = 20 * 1024 * 1024;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const ACTIVE_CONTENT_MESSAGE =
  "This file has macros or other files hidden inside it, so we cannot accept it. Open it, choose Save As, pick a plain Word (.docx) or Excel (.xlsx) file, then upload it again.";

// Parts of an Office file that hold active content, by their path inside the zip.
const ACTIVE_PARTS = [
  /vbaProject\.bin$/i, // a macro project (what a .docm / .xlsm carries)
  /(^|\/)activeX\//i, // ActiveX controls
  /(^|\/)embeddings\//i, // embedded OLE objects (another file, a package, an executable)
  /(^|\/)externalLinks\//i, // links that pull data from other workbooks
];

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/** Offset of the zip's end-of-directory record, or -1 when the buffer isn't a zip. */
function findEocd(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) return i;
  }
  return -1;
}

/** Each central-directory entry: name, sizes, compression method, local header offset. */
function walkCentralDirectory(buf, eocd, visit) {
  const entries = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CENTRAL) break;
    const nameLength = buf.readUInt16LE(pos + 28);
    const entry = {
      method: buf.readUInt16LE(pos + 10),
      compressedSize: buf.readUInt32LE(pos + 20),
      size: buf.readUInt32LE(pos + 24),
      localOffset: buf.readUInt32LE(pos + 42),
      name: buf.toString("utf8", pos + 46, pos + 46 + nameLength),
    };
    pos += 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
    if (visit(entry) === false) return;
  }
}

/** Throws a 400 when the zip declares too many files or too much data. Not a zip: left to the real reader. */
function assertZipIsReasonable(buf, { maxEntries = MAX_ENTRIES, maxUnpackedBytes = MAX_UNPACKED_BYTES } = {}) {
  const eocd = findEocd(buf);
  if (eocd < 0) return;
  if (buf.readUInt16LE(eocd + 10) > maxEntries) throw badRequest("We could not use this file because it has too many parts, which is not normal for a document. Open it in Word or Excel, save it again under a new name, then try again.");
  let total = 0;
  walkCentralDirectory(buf, eocd, (entry) => {
    total += entry.size;
    if (total > maxUnpackedBytes) throw badRequest("We could not use this file because it is too large once opened. Save it again under a new name, then try again.");
  });
}

/** The names of the files inside a zip ([] when it isn't a zip). Nothing is unpacked. */
function listZipEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) return [];
  const names = [];
  walkCentralDirectory(buf, eocd, (entry) => {
    names.push(entry.name);
  });
  return names;
}

/** The bytes of one file inside a zip, or null when it isn't there. Throws a 400 when the zip is unreadable. */
function readZipEntry(buf, wantedName) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw badRequest("We could not open this file. Make sure it is a Word (.docx) or Excel (.xlsx) file. If it is, open it, save it again under a new name, then try again.");

  let found = null;
  walkCentralDirectory(buf, eocd, (entry) => {
    if (entry.name !== wantedName) return true;
    found = entry;
    return false;
  });
  if (!found) return null;

  if (found.size > MAX_ENTRY_BYTES) throw badRequest("This file is too big for us to read. Remove extra pictures or pages, then try again.");
  const { localOffset, compressedSize, method } = found;
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL) {
    throw badRequest("We could not open this file. Make sure it is a Word (.docx) or Excel (.xlsx) file. If it is, open it, save it again under a new name, then try again.");
  }
  const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
  const raw = buf.subarray(start, start + compressedSize);
  if (method === 0) return Buffer.from(raw);
  if (method === 8) {
    try {
      return zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
    } catch {
      throw badRequest("We could not read this file. Open it, save it again under a new name, then try again.");
    }
  }
  throw badRequest("We could not read this file. Open it, save it again under a new name, then try again.");
}

/** A Word file that loads its template from another location when it opens. */
function hasRemoteTemplate(buf) {
  const rels = readZipEntry(buf, "word/_rels/settings.xml.rels");
  if (!rels) return false;
  const relationships = rels.toString("utf8").match(/<Relationship\b[^>]*>/gi) || [];
  return relationships.some((tag) => /attachedTemplate/i.test(tag) && /TargetMode\s*=\s*["']External["']/i.test(tag));
}

/**
 * Throws a 400 when the Office file carries a macro project, ActiveX controls, embedded
 * objects, external workbook links, or a remote template. Not a zip: left to the real reader.
 */
function assertNoActiveContent(buf) {
  const names = listZipEntries(buf);
  if (names.length === 0) return;
  if (names.some((name) => ACTIVE_PARTS.some((pattern) => pattern.test(name)))) {
    throw badRequest(ACTIVE_CONTENT_MESSAGE);
  }
  if (names.includes("word/_rels/settings.xml.rels") && hasRemoteTemplate(buf)) {
    throw badRequest(ACTIVE_CONTENT_MESSAGE);
  }
}

module.exports = {
  assertZipIsReasonable,
  assertNoActiveContent,
  listZipEntries,
  readZipEntry,
  ACTIVE_CONTENT_MESSAGE,
  MAX_ENTRIES,
  MAX_UNPACKED_BYTES,
};
