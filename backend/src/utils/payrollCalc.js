const crypto = require("crypto");

const moneyNumber = (value) => (value == null ? null : Number(value));

/** Approved minutes come from the stored duration, never from a fresh start/end calculation. */
const approvedMinutesFromEntry = (entry) => {
  if (!entry || entry.durationMinutes == null) return null;
  const minutes = Number(entry.durationMinutes);
  if (!Number.isInteger(minutes) || minutes < 0) return null;
  return minutes;
};

const lineAmountFromSnapshot = (minutes, hourlyRate) => {
  const rate = Number(hourlyRate);
  if (!Number.isFinite(rate) || rate < 0) return null;
  return Math.round(((minutes * rate) / 60) * 100) / 100;
};

const dateOnly = (value) => {
  if (!value) return null;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
};

const parseDateOnly = (value, field) => {
  const text = dateOnly(value);
  if (!text) throw new Error(`Invalid ${field}`);
  return text;
};

const localDateInZone = (instant, timeZone) => {
  const date = instant instanceof Date ? instant : new Date(instant);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
};

const entryInPeriod = (entry, periodStart, periodEnd, timeZone) => {
  const day = localDateInZone(entry.startTime, timeZone);
  return day >= dateOnly(periodStart) && day <= dateOnly(periodEnd);
};

const csvEscape = (value) => {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
};

const TEMPORARY_CSV_HEADER = [
  "time_entry_id",
  "employee_id",
  "employee_name",
  "start_time",
  "approved_minutes",
  "cost_rate_snapshot",
  "line_amount",
];

const buildTemporaryPayrollCsv = (lines) => {
  const rows = [TEMPORARY_CSV_HEADER.join(",")];
  for (const line of lines) {
    rows.push(
      [
        csvEscape(line.timeEntryId),
        csvEscape(line.userId),
        csvEscape(line.userName),
        csvEscape(line.startTime),
        csvEscape(line.minutes),
        csvEscape(line.hourlyRate),
        csvEscape(line.lineAmount),
      ].join(",")
    );
  }
  return `${rows.join("\n")}\n`;
};

const checksumCsv = (csv) => crypto.createHash("sha256").update(csv, "utf8").digest("hex");

const sumLineMinutes = (lines) => (lines || []).reduce((sum, line) => sum + Number(line.minutes || 0), 0);

const sumLineAmounts = (lines) =>
  Math.round((lines || []).reduce((sum, line) => sum + Number(line.lineAmount || 0), 0) * 100) / 100;

module.exports = {
  moneyNumber,
  approvedMinutesFromEntry,
  lineAmountFromSnapshot,
  dateOnly,
  parseDateOnly,
  localDateInZone,
  entryInPeriod,
  csvEscape,
  TEMPORARY_CSV_HEADER,
  buildTemporaryPayrollCsv,
  checksumCsv,
  sumLineMinutes,
  sumLineAmounts,
};
