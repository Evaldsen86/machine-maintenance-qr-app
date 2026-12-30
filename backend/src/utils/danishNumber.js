const parseDanishNumber = (raw) => {
  if (raw == null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  let value = String(raw).trim().replace(/\s/g, "");
  if (!value) return null;
  if (value.includes(",")) {
    value = value.replace(/\./g, "").replace(",", ".");
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const parseDanishNumberOrZero = (raw) => {
  const parsed = parseDanishNumber(raw);
  return parsed == null ? 0 : parsed;
};

module.exports = { parseDanishNumber, parseDanishNumberOrZero };
