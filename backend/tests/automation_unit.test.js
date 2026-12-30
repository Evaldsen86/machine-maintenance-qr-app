const { isValidTimezone, nextCronRun, nextRun, planDueRun, jobBackoffMs } = require("../src/jobs/schedule");
const r = require("../src/automation/registry");
const { renderReminder } = require("../src/email/templates/automationReminders");
const { capabilitiesFor } = require("../src/utils/accessControl");

const iso = (d) => d.toISOString();
const H = 3600 * 1000;
const now = new Date("2026-06-10T12:00:00Z");
const ago = (h) => new Date(now.getTime() - h * H);
const timer = r.getRuleType(r.TIMER_RUNNING);
const approval = r.getRuleType(r.APPROVAL_PENDING);
const cfg = (def, extra = {}) => ({ enabled: true, ...def.defaults, emailEnabled: true, inAppEnabled: true, escalation: [], ...extra });

describe("schedules and time zones", () => {
  test("validates IANA zones", () => {
    expect(isValidTimezone("America/Nuuk")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    for (const bad of ["Mars/Base", "", null, "+02:00"]) expect(isValidTimezone(bad)).toBe(false);
  });
  test("daily time follows the company zone", () => {
    expect(iso(nextCronRun("0 8 * * *", "Europe/Copenhagen", now))).toBe("2026-06-11T06:00:00.000Z");
    expect(iso(nextCronRun("0 8 * * *", "America/New_York", now))).toBe("2026-06-11T12:00:00.000Z");
    expect(iso(nextCronRun("0 9 * * *", "America/New_York", now))).toBe("2026-06-10T13:00:00.000Z");
  });
  test("weekdays skip the weekend", () => {
    expect(iso(nextCronRun("0 8 * * 1-5", "UTC", new Date("2026-06-12T09:00:00Z")))).toBe("2026-06-15T08:00:00.000Z");
  });
  test("nonexistent local time runs at the next valid instant", () => {
    expect(iso(nextCronRun("30 2 * * *", "Europe/Copenhagen", new Date("2026-03-28T12:00:00Z")))).toBe("2026-03-29T01:00:00.000Z");
  });
  test("repeated local time runs once", () => {
    const first = nextCronRun("30 2 * * *", "Europe/Copenhagen", new Date("2026-10-24T12:00:00Z"));
    expect(iso(first)).toBe("2026-10-25T00:30:00.000Z");
    expect(iso(nextCronRun("30 2 * * *", "Europe/Copenhagen", first))).toBe("2026-10-26T01:30:00.000Z");
  });
  test("downtime collapses into one run", () => {
    const s = { intervalSeconds: 900, nextRunAt: ago(5), catchUpPolicy: "run_once" };
    const plan = planDueRun(s, now);
    expect(plan.fire).toBe(true);
    expect(plan.nextRunAt.getTime()).toBe(now.getTime() + 900000);
    expect(planDueRun({ ...s, catchUpPolicy: "skip" }, now).fire).toBe(false);
  });
  test("rejects unsupported schedules", () => {
    expect(() => nextRun({ cron: "* * * * *" }, now)).toThrow();
    expect(() => nextRun({ intervalSeconds: 0 }, now)).toThrow();
  });
  test("backoff grows exponentially and is capped", () => {
    expect([1, 2, 3].map((a) => jobBackoffMs(a, () => 0))).toEqual([30000, 60000, 120000]);
    expect(jobBackoffMs(20, () => 0)).toBe(H);
    expect(jobBackoffMs(1, () => 1)).toBe(36000);
  });
});

describe("rules", () => {
  const [step] = r.stepsFor(cfg(timer));
  const running = { status: "active", startTime: ago(11), endTime: null, deletedAt: null };

  test("only a running timer past the threshold matches", () => {
    expect(r.isDue(timer, running, step, now)).toBe(true);
    expect(r.isDue(timer, { ...running, startTime: ago(9) }, step, now)).toBe(false);
    expect(r.isDue(timer, { ...running, endTime: ago(1) }, step, now)).toBe(false);
    expect(r.isDue(timer, { ...running, deletedAt: ago(1) }, step, now)).toBe(false);
    expect(r.isDue(timer, { ...running, status: "archived" }, step, now)).toBe(false);
  });
  test("escalation adds to the threshold", () => {
    const steps = r.stepsFor(cfg(timer, { escalation: [{ afterHours: 2, recipientConfig: {} }] }));
    expect(steps[1]).toMatchObject({ step: "escalation_1", afterHours: 12 });
    expect(r.isDue(timer, running, steps[1], now)).toBe(false);
  });
  test("only submitted entries past the threshold match", () => {
    const [s] = r.stepsFor(cfg(approval));
    const e = { status: "submitted", submittedAt: ago(49), createdAt: ago(60) };
    expect(r.isDue(approval, e, s, now)).toBe(true);
    expect(r.isDue(approval, { ...e, submittedAt: ago(47) }, s, now)).toBe(false);
    for (const status of ["approved", "rejected", "correction_requested"]) expect(r.isDue(approval, { ...e, status }, s, now)).toBe(false);
    expect(r.isDue(approval, { ...e, submittedAt: null }, s, now)).toBe(true);
    expect(approval.occurrenceKey(e)).not.toBe(approval.occurrenceKey({ ...e, submittedAt: ago(1) }));
  });
  test("configuration is validated", () => {
    const ok = (def, extra) => r.ruleConfigSchema(def).safeParse(cfg(def, extra)).success;
    expect(ok(timer)).toBe(true);
    expect(ok(approval)).toBe(true);
    expect(ok(timer, { conditions: { thresholdHours: 0 } })).toBe(false);
    expect(ok(timer, { emailEnabled: false, inAppEnabled: false })).toBe(false);
    expect(ok(timer, { escalation: [{ afterHours: 2 }] })).toBe(true);
    expect(ok(approval, { escalation: [{ afterHours: 2 }] })).toBe(false);
    expect(ok(approval, { recipientConfig: { roleCodes: ["technician"] } })).toBe(false);
    expect(ok(approval, { recipientConfig: { roleCodes: ["leader"], externalEmails: ["x@y.z"] } })).toBe(false);
    expect(ok(approval, { schedule: { frequency: "daily", time: "25:00" } })).toBe(false);
    expect(r.getRuleType("toString")).toBeNull();
  });
  test("schedule mapping and dedup key", () => {
    expect(r.toJobSchedule({ frequency: "weekdays", time: "07:30" }).cron).toBe("30 7 * * 1-5");
    expect(r.toJobSchedule({ frequency: "interval", intervalMinutes: 15 }).intervalSeconds).toBe(900);
    expect(r.deliveryKey({ ruleId: "r", entityId: "e", occurrenceKey: "o", step: "initial", channel: "email", recipientKey: "u" })).toBe("r:e:o:initial:email:u");
  });
});

test("templates escape, use the company zone and keep subjects on one line", () => {
  const m = renderReminder({ kind: "timer_escalation", thresholdHours: 12, timezone: "Asia/Tokyo", items: [{ employeeName: "<b>A</b>\nB", startTime: now }] });
  expect(m.html).not.toContain("<b>A</b>");
  expect(m.subject).not.toContain("\n");
  expect(m.text).toMatch(/21[.:]00/);
  const d = renderReminder({ kind: "approval_digest", thresholdHours: 48, timezone: "UTC", items: Array(12).fill({ employeeName: "A", startTime: now, durationMinutes: 60 }) });
  expect(d.subject).toContain("12 tidsregistreringer");
  expect(d.text).toContain("og 2 mere");
});

test("automation capabilities", () => {
  const c = (roles) => capabilitiesFor({ roles, permissions: [] });
  expect(c(["admin"])).toMatchObject({ readAutomation: true, manageAutomation: true });
  expect(c(["leader"])).toMatchObject({ readAutomation: true, manageAutomation: false });
  expect(c(["technician"])).toMatchObject({ readAutomation: false, manageAutomation: false });
});
