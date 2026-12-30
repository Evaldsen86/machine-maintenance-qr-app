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

const sanitizeJpeg = (buf) => {
  const parts = [buf.subarray(0, 2)];
  let pos = 2;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1];
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xda) {
      // Scan data: keep up to the final end-of-image marker, dropping appended data.
      const eoi = buf.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (eoi < pos) return null;
      parts.push(buf.subarray(pos, eoi + 2));
      return Buffer.concat(parts);
    }
    const len = buf.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > buf.length) return null;
    // Keep APP0 (JFIF) and APP14 (colour transform); drop other APPn and comments.
    const drop = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
    if (!drop) parts.push(buf.subarray(pos, pos + 2 + len));
    pos += 2 + len;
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
