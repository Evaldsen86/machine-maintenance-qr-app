// Pure scheduling helpers. Instants are UTC; cron schedules use local wall time.
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const SKIP_GRACE_MS = 5 * MINUTE;

const formatters = new Map();
const formatterFor = (timeZone) => {
  if (!formatters.has(timeZone)) {
    formatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    );
  }
  return formatters.get(timeZone);
};

const isValidTimezone = (tz) => {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  // Only IANA names; reject raw offsets such as "+02:00".
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
};

/** Wall-clock time in `tz`, expressed as if it were a UTC timestamp. */
const wallClock = (instant, tz) => {
  const p = {};
  for (const { type, value } of formatterFor(tz).formatToParts(new Date(instant))) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
};

const offsetAt = (instant, tz) => wallClock(instant, tz) - Math.floor(instant / 1000) * 1000;

/**
 * Convert a wall-clock time to an instant. A repeated time resolves to its
 * first occurrence; a nonexistent time resolves to the next valid instant.
 */
const wallToInstant = (wall, tz) => {
  const before = offsetAt(wall - DAY, tz);
  const after = offsetAt(wall + DAY, tz);
  const candidates = [...new Set([before, after])]
    .map((o) => wall - o)
    .filter((t) => wallClock(t, tz) === wall)
    .sort((a, b) => a - b);
  if (candidates.length) return candidates[0];
  // Gap: find the transition instant by binary search on whole seconds.
  let lo = Math.floor((wall - after) / 1000);
  let hi = Math.floor((wall - before) / 1000);
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (offsetAt(mid * 1000, tz) === before) lo = mid;
    else hi = mid;
  }
  return hi * 1000;
};

const parseDays = (field) => {
  if (field === "*") return new Set([0, 1, 2, 3, 4, 5, 6]);
  const days = new Set();
  for (const part of field.split(",")) {
    const m = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!m) throw new Error(`Unsupported cron day field: ${field}`);
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (to < from) throw new Error(`Unsupported cron day range: ${part}`);
    for (let d = from; d <= to; d += 1) days.add(d % 7);
  }
  return days;
};

/** Supports the subset "M H * * DOW". */
const parseCron = (cron) => {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(String(cron || "").trim());
  if (!m || Number(m[1]) > 59 || Number(m[2]) > 23) throw new Error(`Unsupported cron expression: ${cron}`);
  return { minute: Number(m[1]), hour: Number(m[2]), days: parseDays(m[3]) };
};

const nextCronRun = (cron, tz, after) => {
  const { minute, hour, days } = parseCron(cron);
  const zone = isValidTimezone(tz) ? tz : "UTC";
  const from = new Date(after).getTime();
  const today = Math.floor(wallClock(from, zone) / DAY) * DAY;
  for (let i = 0; i <= 8; i += 1) {
    const day = today + i * DAY;
    if (!days.has(new Date(day).getUTCDay())) continue;
    const t = wallToInstant(day + (hour * 60 + minute) * MINUTE, zone);
    if (t > from) return new Date(t);
  }
  throw new Error(`No upcoming run for cron: ${cron}`);
};

const nextRun = ({ cron, intervalSeconds, timezone }, after) => {
  if (cron) return nextCronRun(cron, timezone, after);
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 1) throw new Error("Schedule needs cron or intervalSeconds");
  return new Date(new Date(after).getTime() + intervalSeconds * 1000);
};

/**
 * Decide what to do with a due schedule. Missed slots collapse into at most
 * one run, and the next slot is always in the future.
 */
const planDueRun = (schedule, now) => {
  const slot = new Date(schedule.nextRunAt).getTime();
  const at = new Date(now).getTime();
  let next;
  if (schedule.cron) {
    next = nextCronRun(schedule.cron, schedule.timezone, at);
  } else {
    nextRun(schedule, slot);
    const step = schedule.intervalSeconds * 1000;
    next = new Date(slot + (Math.floor((at - slot) / step) + 1) * step);
  }
  const fire = schedule.catchUpPolicy !== "skip" || at - slot <= SKIP_GRACE_MS;
  return { fire, scheduledFor: new Date(slot), nextRunAt: next };
};

/** Exponential backoff with up to 20% jitter: 30s, 60s, 120s ... capped at 1h. */
const jobBackoffMs = (attempt, random = Math.random) => {
  const base = Math.min(30 * 1000 * 2 ** Math.max(0, attempt - 1), 60 * MINUTE);
  return Math.round(base * (1 + 0.2 * random()));
};

module.exports = { isValidTimezone, nextCronRun, nextRun, planDueRun, parseCron, jobBackoffMs, wallToInstant };
