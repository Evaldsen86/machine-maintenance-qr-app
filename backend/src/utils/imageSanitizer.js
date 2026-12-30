// Validates JPEG/PNG by content and drops metadata (EXIF/GPS, comments, text chunks).
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "sRGB", "cHRM"]);

const sanitizePng = (buf) => {
  const parts = [PNG_SIG];
  let pos = 8;
  let first = true;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const end = pos + 12 + len;
    if (end > buf.length) return null;
    if (first && type !== "IHDR") return null;
    first = false;
    if (PNG_KEEP.has(type)) parts.push(buf.subarray(pos, end));
    if (type === "IEND") return Buffer.concat(parts);
    pos = end;
  }
  return null;
};

const isRestart = (marker) => marker >= 0xd0 && marker <= 0xd7;

// Returns the offset of the marker that ends the entropy-coded data, or -1.
const findScanEnd = (buf, start) => {
  let pos = buf.indexOf(0xff, start);
  while (pos !== -1 && pos + 1 < buf.length) {
    const next = buf[pos + 1];
    if (next === 0xff) pos += 1;
    else if (next === 0x00 || isRestart(next)) pos = buf.indexOf(0xff, pos + 2);
    else return pos;
  }
  return -1;
};

const sanitizeJpeg = (buf) => {
  const parts = [buf.subarray(0, 2)];
  let pos = 2;
  let seenScan = false;
  // Walk every segment, including those between scans, up to the first end-of-image marker.
  while (pos + 2 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xd9) {
      if (!seenScan) return null;
      parts.push(buf.subarray(pos, pos + 2));
      return Buffer.concat(parts);
    }
    if (isRestart(marker) && seenScan) {
      parts.push(buf.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    if (pos + 4 > buf.length) return null;
    const len = buf.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > buf.length) return null;
    let end = pos + 2 + len;
    if (marker === 0xda) {
      seenScan = true;
      end = findScanEnd(buf, end);
      if (end === -1) return null;
    }
    // Keep structural segments, APP0 (JFIF) and APP14 (colour transform); drop other APPn, reserved segments and comments.
    const keep = marker <= 0xe0 || marker === 0xee;
    if (keep) parts.push(buf.subarray(pos, end));
    pos = end;
  }
  return null;
};

const sanitizeImage = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  if (buf.subarray(0, 8).equals(PNG_SIG)) {
    const data = sanitizePng(buf);
    return data && { mimeType: "image/png", data };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    const data = sanitizeJpeg(buf);
    return data && { mimeType: "image/jpeg", data };
  }
  return null;
};

module.exports = { sanitizeImage };
