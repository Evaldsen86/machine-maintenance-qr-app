const readCookie = (header, name) => {
  if (!header || typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
};

const refreshCookie = ({ name, value, maxAgeSec, secure, clear = false }) => {
  const parts = [
    `${name}=${clear ? "" : encodeURIComponent(value)}`,
    "Path=/api/v1/auth",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${clear ? 0 : maxAgeSec}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

// Readable hint only. It lets the SPA skip refresh on public QR pages for anonymous visitors.
const sessionHintCookie = ({ maxAgeSec, secure, clear = false }) => {
  const parts = [
    `maskiina_signed_in=${clear ? "" : "1"}`,
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${clear ? 0 : maxAgeSec}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

module.exports = { readCookie, refreshCookie, sessionHintCookie };
