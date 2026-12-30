export const parseDanishNumber = (raw: unknown): number | null => {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let value = String(raw).trim().replace(/\s/g, '');
  if (!value) return null;
  if (value.includes(',')) {
    value = value.replace(/\./g, '').replace(',', '.');
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const parseDanishNumberOrZero = (raw: unknown): number => parseDanishNumber(raw) ?? 0;

export const detectCsvDelimiter = (headerLine: string): ',' | ';' => {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (const c of headerLine) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && c === ',') commas += 1;
    else if (!inQuotes && c === ';') semis += 1;
  }
  return semis > commas ? ';' : ',';
};
