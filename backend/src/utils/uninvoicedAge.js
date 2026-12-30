const DAY_MS = 24 * 60 * 60 * 1000;
const REMINDER_DAYS = [3, 7, 14];
const DELAY_REASONS = ["missing_hours", "awaiting_customer_po", "dispute", "missing_parts_price", "other"];

const AGE_BUCKETS = [
  { key: "0_2", min: 0, max: 2 },
  { key: "3_6", min: 3, max: 6 },
  { key: "7_13", min: 7, max: 13 },
  { key: "14_plus", min: 14, max: Number.POSITIVE_INFINITY },
];

const ageDays = (approvedAt, now = new Date()) => {
  if (!approvedAt) return 0;
  const start = new Date(approvedAt).getTime();
  const end = new Date(now).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / DAY_MS);
};

const ageBucket = (days) => {
  const age = Number(days) || 0;
  const match = AGE_BUCKETS.find((bucket) => age >= bucket.min && age <= bucket.max);
  return match ? match.key : "14_plus";
};

const dueReminderDays = (days) => REMINDER_DAYS.filter((threshold) => Number(days) >= threshold);

const uninvoicedReminderKey = ({ companyId, sourceKind, sourceId, thresholdDays }) =>
  `uninvoiced-reminder:${companyId}:${sourceKind}:${sourceId}:${thresholdDays}`;

const emptyBuckets = () =>
  Object.fromEntries(AGE_BUCKETS.map((bucket) => [bucket.key, { count: 0, totalAmount: 0 }]));

module.exports = {
  DAY_MS,
  REMINDER_DAYS,
  DELAY_REASONS,
  AGE_BUCKETS,
  ageDays,
  ageBucket,
  dueReminderDays,
  uninvoicedReminderKey,
  emptyBuckets,
};
