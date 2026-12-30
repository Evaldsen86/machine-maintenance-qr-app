// Fixed catalogue of rule types. Pure: no database access.
const { z } = require("zod");

const HOUR = 3600 * 1000;
const TIMER_RUNNING = "workshop.timer_running";
const APPROVAL_PENDING = "workshop.approval_pending";
const APPROVER_ROLES = ["leader", "admin"];

const hours = z.number().min(0.25).max(720);

const approverRecipients = z
  .object({
    userIds: z.array(z.string().uuid()).max(50).default([]),
    roleCodes: z.array(z.enum(APPROVER_ROLES)).max(2).default([]),
  })
  .strict()
  .refine((c) => c.userIds.length + c.roleCodes.length > 0, "Choose at least one recipient");

const scheduleSchema = z.discriminatedUnion("frequency", [
  z.object({ frequency: z.literal("interval"), intervalMinutes: z.number().int().min(5).max(1440) }).strict(),
  z.object({ frequency: z.literal("daily"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).strict(),
  z.object({ frequency: z.literal("weekdays"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).strict(),
]);

const defaultApprovers = () => ({ userIds: [], roleCodes: [...APPROVER_ROLES] });

const REGISTRY = {
  [TIMER_RUNNING]: {
    ruleType: TIMER_RUNNING,
    name: "Glemt timer",
    description: "Giver medarbejderen besked, når en timer har kørt for længe.",
    deliveryMode: "individual",
    inAppSeverity: "warning",
    supportsEscalation: true,
    defaults: {
      conditions: { thresholdHours: 10 },
      schedule: { frequency: "interval", intervalMinutes: 15 },
      recipientConfig: { relations: ["entry_owner"] },
    },
    recipientsSchema: z.object({ relations: z.tuple([z.literal("entry_owner")]) }).strict(),
    // A stopped timer keeps status "active" and only gains an endTime.
    openWhere: { status: "active", endTime: null, deletedAt: null },
    isOpen: (e) => Boolean(e) && !e.deletedAt && e.status === "active" && !e.endTime,
    anchor: (e) => new Date(e.startTime),
    // Editing the start time does not make it a new timer.
    occurrenceKey: () => "running",
    dueWhere: (cutoff) => ({ startTime: { lte: cutoff } }),
    orderBy: { startTime: "asc" },
    audience: (step) => (step === "initial" ? "owner" : "approvers"),
    kind: (step) => (step === "initial" ? "timer_owner" : "timer_escalation"),
  },
  [APPROVAL_PENDING]: {
    ruleType: APPROVAL_PENDING,
    name: "Tid afventer godkendelse",
    description: "Minder ledere og administratorer om indsendt tid, der har ventet for længe.",
    deliveryMode: "digest",
    inAppSeverity: "info",
    supportsEscalation: false,
    defaults: {
      conditions: { thresholdHours: 48 },
      schedule: { frequency: "daily", time: "08:00" },
      recipientConfig: defaultApprovers(),
    },
    recipientsSchema: approverRecipients,
    openWhere: { status: "submitted", deletedAt: null },
    isOpen: (e) => Boolean(e) && !e.deletedAt && e.status === "submitted",
    // An admin override can set "submitted" without submittedAt.
    anchor: (e) => new Date(e.submittedAt || e.createdAt),
    occurrenceKey: (e) => (e.submittedAt ? new Date(e.submittedAt).toISOString() : "unspecified"),
    dueWhere: (cutoff) => ({
      OR: [{ submittedAt: { lte: cutoff } }, { submittedAt: null, createdAt: { lte: cutoff } }],
    }),
    orderBy: { submittedAt: "asc" },
    audience: () => "approvers",
    kind: () => "approval_digest",
  },
};

const getRuleType = (type) => (Object.prototype.hasOwnProperty.call(REGISTRY, type) ? REGISTRY[type] : null);

const escalationSchema = (def) =>
  z
    .array(
      z
        .object({
          afterHours: hours,
          recipientConfig: approverRecipients.default(defaultApprovers()),
          severity: z.enum(["info", "warning", "critical"]).default("critical"),
        })
        .strict()
    )
    .max(def.supportsEscalation ? 3 : 0)
    .refine((steps) => steps.every((s, i) => i === 0 || s.afterHours > steps[i - 1].afterHours), "Escalation steps must increase");

const ruleConfigSchema = (def) =>
  z
    .object({
      enabled: z.boolean(),
      conditions: z.object({ thresholdHours: hours }).strict(),
      schedule: scheduleSchema,
      recipientConfig: def.recipientsSchema,
      emailEnabled: z.boolean(),
      inAppEnabled: z.boolean(),
      escalation: escalationSchema(def),
    })
    .refine((c) => !c.enabled || c.emailEnabled || c.inAppEnabled, "Choose at least one channel");

const toJobSchedule = (schedule) => {
  if (schedule.frequency === "interval") return { cron: null, intervalSeconds: schedule.intervalMinutes * 60 };
  const [h, m] = schedule.time.split(":").map(Number);
  return { cron: `${m} ${h} * * ${schedule.frequency === "weekdays" ? "1-5" : "*"}`, intervalSeconds: null };
};

/** Steps of a rule with the total hours after the anchor at which each is due. */
const stepsFor = (rule) => {
  const base = rule.conditions.thresholdHours;
  return [
    { step: "initial", afterHours: base, recipientConfig: rule.recipientConfig, severity: rule.inAppSeverity },
    ...(rule.escalation || []).map((s, i) => ({
      step: `escalation_${i + 1}`,
      afterHours: base + s.afterHours,
      recipientConfig: s.recipientConfig,
      severity: s.severity || "critical",
    })),
  ];
};

const dueAt = (def, entry, step) => new Date(def.anchor(entry).getTime() + step.afterHours * HOUR);
const isDue = (def, entry, step, now) => def.isOpen(entry) && dueAt(def, entry, step) <= now;

const deliveryKey = ({ ruleId, entityId, occurrenceKey, step, channel, recipientKey }) =>
  [ruleId, entityId, occurrenceKey, step, channel, recipientKey].join(":");

const candidateWhere = (def, companyId, rule, now) => ({
  companyId,
  ...def.openWhere,
  ...def.dueWhere(new Date(now.getTime() - rule.conditions.thresholdHours * HOUR)),
});

module.exports = {
  REGISTRY,
  TIMER_RUNNING,
  APPROVAL_PENDING,
  APPROVER_ROLES,
  getRuleType,
  ruleConfigSchema,
  toJobSchedule,
  stepsFor,
  dueAt,
  isDue,
  deliveryKey,
  candidateWhere,
};
