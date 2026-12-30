const crypto = require("crypto");
const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("../services/auditLogService");
const { getSetting, validateRecipientConfig } = require("../services/notificationSettingsService");
const { NOTIFICATION_TYPES } = require("../email/notificationTypes");
const { getProvider } = require("../email/emailDispatcher");
const { isLeader } = require("../utils/timeEntryRoles");
const { capabilitiesFor } = require("../utils/accessControl");
const { enqueueJob } = require("../jobs/queue");
const { isValidTimezone, nextRun } = require("../jobs/schedule");
const { REGISTRY, APPROVAL_PENDING, APPROVER_ROLES, getRuleType, ruleConfigSchema, toJobSchedule, candidateWhere } = require("./registry");
const { configOf, scheduleKey, maxAttemptsOf } = require("./engine");
const { loadUsers, withdrawUnsent, zoneOf } = require("./lifecycle");

const audit = (tx, auth, req, action, entityType, entityId, details) =>
  recordAuditLog({ tx, companyId: auth.companyId, actorUserId: auth.userId, action, entityType, entityId, details, ipAddress: req?.ip, userAgent: req?.get?.("user-agent") });

/** Suggest the recipients already chosen for the immediate submit notification. */
const suggestedApprovers = async (companyId) => {
  const setting = await getSetting(companyId, NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED);
  if (!setting.id) return null;
  const roleCodes = setting.recipientConfig.roleCodes.filter((r) => APPROVER_ROLES.includes(r));
  const users = await loadUsers(prisma, companyId, setting.recipientConfig.userIds);
  const userIds = [...users.values()].filter(isLeader).map((u) => u.userId);
  return roleCodes.length + userIds.length ? { userIds, roleCodes } : null;
};

const defaultsFor = async (companyId, def) => ({
  enabled: false,
  ...def.defaults,
  recipientConfig: (def.ruleType === APPROVAL_PENDING && (await suggestedApprovers(companyId))) || def.defaults.recipientConfig,
  emailEnabled: true,
  inAppEnabled: true,
  escalation: [],
});

const present = async (companyId, def, rule, schedule) => ({
  id: rule?.id || null,
  ruleType: def.ruleType,
  name: def.name,
  description: def.description,
  supportsEscalation: def.supportsEscalation,
  deliveryMode: def.deliveryMode,
  version: rule?.version || 0,
  ...(rule ? configOf(rule) : await defaultsFor(companyId, def)),
  nextRunAt: schedule?.enabled ? schedule.nextRunAt : null,
  lastRunAt: schedule?.lastRunAt || null,
});

const presentOne = async (rule) =>
  present(rule.companyId, getRuleType(rule.ruleType), rule, await prisma.jobSchedule.findUnique({ where: { companyId_key: { companyId: rule.companyId, key: scheduleKey(rule.id) } } }));

const catalogue = () =>
  Object.values(REGISTRY).map((d) => ({ ruleType: d.ruleType, name: d.name, description: d.description, supportsEscalation: d.supportsEscalation, deliveryMode: d.deliveryMode, defaults: d.defaults }));

const listRules = async ({ companyId }) => {
  const [rules, schedules] = await Promise.all([
    prisma.automationRule.findMany({ where: { companyId, archivedAt: null }, orderBy: { createdAt: "asc" } }),
    prisma.jobSchedule.findMany({ where: { companyId } }),
  ]);
  return Promise.all(
    Object.values(REGISTRY).map((def) => {
      const rule = rules.find((r) => r.ruleType === def.ruleType);
      return present(companyId, def, rule, rule && schedules.find((s) => s.key === scheduleKey(rule.id)));
    })
  );
};

const loadRule = async (companyId, id, db = prisma) => {
  const rule = await db.automationRule.findFirst({ where: { companyId, id, archivedAt: null } });
  if (!rule || !getRuleType(rule.ruleType)) throw new ApiError(404, "Rule not found");
  return rule;
};

const validateRecipients = async (companyId, cfg) => {
  if (!cfg.userIds) return;
  // "leader" is a built-in approver role even before the company has created it.
  await validateRecipientConfig(companyId, { userIds: [...new Set(cfg.userIds)], roleCodes: [], externalEmails: [] });
  const users = await loadUsers(prisma, companyId, cfg.userIds);
  if (cfg.userIds.some((id) => !isLeader(users.get(id)))) throw new ApiError(400, "Recipients must be active leaders or admins");
};

const parseConfig = async (companyId, def, input) => {
  const parsed = ruleConfigSchema(def).safeParse(input);
  if (!parsed.success) throw new ApiError(400, "Validation failed", parsed.error.flatten());
  await validateRecipients(companyId, parsed.data.recipientConfig);
  for (const s of parsed.data.escalation) await validateRecipients(companyId, s.recipientConfig);
  return parsed.data;
};

const firstRun = (spec, timezone, now) => (spec.cron ? nextRun({ ...spec, timezone }, now) : now);

const applyTimezone = async (tx, auth, req, timezone, now) => {
  if (!isValidTimezone(timezone)) throw new ApiError(400, "Unknown time zone");
  const company = await tx.company.findUnique({ where: { id: auth.companyId } });
  if (company.timezone === timezone) return;
  await tx.company.update({ where: { id: auth.companyId }, data: { timezone } });
  const schedules = await tx.jobSchedule.findMany({ where: { companyId: auth.companyId } });
  for (const s of schedules) {
    await tx.jobSchedule.update({ where: { id: s.id }, data: { timezone, ...(s.cron ? { nextRunAt: nextRun({ ...s, timezone }, now) } : {}) } });
  }
  await audit(tx, auth, req, "update", "company", auth.companyId, { field: "timezone", from: company.timezone, to: timezone });
};

const lockCompany = (tx, companyId) => tx.$queryRaw`SELECT id FROM companies WHERE id = ${companyId}::uuid FOR NO KEY UPDATE`;

const syncSchedule = async (tx, rule, timezone, now) => {
  const spec = toJobSchedule(rule.schedule);
  const data = { ...spec, timezone, enabled: rule.enabled, nextRunAt: firstRun(spec, timezone, now), type: "automation.evaluate", payload: { ruleId: rule.id }, catchUpPolicy: "run_once" };
  const key = scheduleKey(rule.id);
  await tx.jobSchedule.upsert({ where: { companyId_key: { companyId: rule.companyId, key } }, create: { companyId: rule.companyId, key, ...data }, update: data });
};

/** The column defaults to UTC, so the first activation must state a zone. */
const resolveZone = async (tx, auth, req, timezone, enabling, now) => {
  if (timezone !== undefined) await applyTimezone(tx, auth, req, timezone, now);
  const company = await tx.company.findUnique({ where: { id: auth.companyId } });
  if (enabling && timezone === undefined && (!isValidTimezone(company.timezone) || company.timezone === "UTC")) {
    const chosen = await tx.jobSchedule.count({ where: { companyId: auth.companyId, type: "automation.evaluate" } });
    if (!chosen) throw new ApiError(400, "Choose a company time zone before enabling a rule");
  }
  return zoneOf(company);
};

const createRule = async (auth, { ruleType, timezone, ...input }, req) => {
  const def = getRuleType(ruleType);
  if (!def) throw new ApiError(400, "Unknown rule type");
  const { companyId } = auth;
  const config = await parseConfig(companyId, def, { ...(await defaultsFor(companyId, def)), ...input });
  const now = new Date();
  const rule = await prisma.$transaction(async (tx) => {
    await lockCompany(tx, companyId);
    // One rule per type in this release, so nobody is reminded twice.
    if (await tx.automationRule.count({ where: { companyId, ruleType, archivedAt: null } })) throw new ApiError(409, "Rule already exists");
    const zone = await resolveZone(tx, auth, req, timezone, config.enabled, now);
    const created = await tx.automationRule.create({ data: { companyId, ruleType, name: def.name, deliveryMode: def.deliveryMode, inAppSeverity: def.inAppSeverity, ...config } });
    if (config.enabled) await syncSchedule(tx, created, zone, now);
    await audit(tx, auth, req, "create", "automation_rule", created.id, { ruleType, ...config });
    return created;
  });
  return presentOne(rule);
};

const updateRule = async (auth, id, { timezone, version, ...input }, req) => {
  const { companyId } = auth;
  const before = await loadRule(companyId, id);
  if (version !== undefined && version !== before.version) throw new ApiError(409, "Rule was changed by someone else");
  const config = await parseConfig(companyId, getRuleType(before.ruleType), { ...configOf(before), ...input });
  const now = new Date();
  const rule = await prisma.$transaction(async (tx) => {
    await lockCompany(tx, companyId);
    await tx.$queryRaw`SELECT id FROM automation_rules WHERE company_id = ${companyId}::uuid ORDER BY id FOR UPDATE`;
    const zone = await resolveZone(tx, auth, req, timezone, config.enabled, now);
    const current = await loadRule(companyId, id, tx);
    if (current.version !== before.version) throw new ApiError(409, "Rule was changed by someone else");
    const updated = await tx.automationRule.update({ where: { id }, data: { ...config, version: { increment: 1 }, consecutiveFailures: 0 } });
    if (config.enabled || (await tx.jobSchedule.count({ where: { companyId, key: scheduleKey(id) } }))) await syncSchedule(tx, updated, zone, now);
    if (!config.enabled) await withdrawUnsent(tx, companyId, id, now);
    await audit(tx, auth, req, "update", "automation_rule", id, { ruleType: updated.ruleType, version: updated.version, before: configOf(current), after: config });
    return updated;
  }, { timeout: 20000 });
  return presentOne(rule);
};

const setTimezone = async (auth, timezone, req) => {
  await prisma.$transaction(async (tx) => {
    await lockCompany(tx, auth.companyId);
    const before = await tx.company.findUnique({ where: { id: auth.companyId } });
    await applyTimezone(tx, auth, req, timezone, new Date());
    if (before?.timezone === timezone) {
      await audit(tx, auth, req, "update", "company", auth.companyId, { field: "timezone", unchanged: true, timezone });
    }
  });
  return { timezone };
};

const runNow = async (auth, id, req) => {
  const { companyId } = auth;
  const job = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM automation_rules WHERE company_id = ${companyId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    const rule = await loadRule(companyId, id, tx);
    if (!rule.enabled) throw new ApiError(409, "Rule is disabled");
    const pending = await tx.job.findFirst({ where: { companyId, type: "automation.evaluate", status: { in: ["queued", "running"] }, payload: { path: ["ruleId"], equals: id } } });
    if (pending) return pending;
    const created = await enqueueJob({ companyId, type: "automation.evaluate", payload: { ruleId: id, triggerKind: "manual" }, idempotencyKey: `manual:${crypto.randomUUID()}`, priority: 10, maxAttempts: maxAttemptsOf(rule) }, tx);
    await audit(tx, auth, req, "create", "job", created.id, { ruleId: id, trigger: "manual" });
    return created;
  });
  return { jobId: job.id, status: job.status };
};

const dryRun = async ({ companyId }, id) => {
  const rule = await loadRule(companyId, id);
  const matchedCount = await prisma.timeEntry.count({ where: candidateWhere(getRuleType(rule.ruleType), companyId, rule, new Date()) });
  return { matchedCount };
};

// Raw errors can expose internals; leaders only see that something failed.
const visibleError = (auth, err) => (!err ? null : capabilitiesFor(auth).manageAutomation ? err : "error");

const listExecutions = async (auth, { limit = 20 } = {}) => {
  const rows = await prisma.automationExecution.findMany({
    where: { companyId: auth.companyId },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { rule: { select: { ruleType: true, name: true } } },
  });
  return rows.map((e) => ({
    id: e.id, ruleId: e.ruleId, ruleType: e.rule.ruleType, ruleName: e.rule.name, triggerKind: e.triggerKind, status: e.status,
    scheduledFor: e.scheduledFor, startedAt: e.startedAt, finishedAt: e.finishedAt, attemptCount: e.attemptCount,
    matchedCount: e.matchedCount, deliveredCount: e.deliveredCount, skippedCount: e.skippedCount, result: e.result,
    lastError: visibleError(auth, e.lastError),
  }));
};

const listDeliveries = async (auth, { limit = 30 } = {}) => {
  const { companyId } = auth;
  const rows = await prisma.automationDelivery.findMany({
    where: { companyId },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: limit,
    include: { rule: { select: { ruleType: true, name: true } } },
  });
  const [mails, users, entries] = await Promise.all([
    prisma.emailOutbox.findMany({ where: { companyId, id: { in: rows.map((r) => r.emailOutboxId).filter(Boolean) } }, select: { id: true, status: true, isSimulated: true, attemptCount: true, maxAttempts: true, scheduledAt: true, sentAt: true } }),
    prisma.user.findMany({ where: { companyId, id: { in: rows.map((r) => r.recipientUserId).filter(Boolean) } }, select: { id: true, fullName: true } }),
    prisma.timeEntry.findMany({ where: { companyId, id: { in: rows.map((r) => r.entityId) } }, select: { id: true, user: { select: { fullName: true } } } }),
  ]);
  const index = (list) => new Map(list.map((x) => [x.id, x]));
  const [m, u, e] = [index(mails), index(users), index(entries)];
  return rows.map((d) => {
    const mail = m.get(d.emailOutboxId);
    const retrying = d.status === "queued" && mail?.status === "failed";
    return {
      id: d.id, executionId: d.executionId, ruleType: d.rule.ruleType, ruleName: d.rule.name, entityId: d.entityId,
      subjectName: e.get(d.entityId)?.user.fullName || null, recipientName: u.get(d.recipientUserId)?.fullName || null,
      step: d.step, channel: d.channel, status: d.status, attemptCount: mail ? mail.attemptCount : d.attemptCount,
      isSimulated: Boolean(mail?.isSimulated), nextAttemptAt: retrying ? mail.scheduledAt : null,
      lastError: d.status === "cancelled" ? d.lastError : visibleError(auth, d.lastError),
      createdAt: d.createdAt, resolvedAt: d.resolvedAt,
    };
  });
};

const retryDelivery = async (auth, id, req) => {
  const { companyId } = auth;
  return prisma.$transaction(async (tx) => {
    const d = await tx.automationDelivery.findFirst({ where: { companyId, id }, include: { rule: true } });
    if (!d) throw new ApiError(404, "Delivery not found");
    if (d.status !== "failed" || !d.emailOutboxId || d.resolvedAt || !d.rule.enabled) throw new ApiError(409, "Delivery cannot be retried");
    const mail = await tx.emailOutbox.findFirst({ where: { companyId, id: d.emailOutboxId } });
    const { count } = await tx.emailOutbox.updateMany({
      where: { companyId, id: mail.id, status: "failed", attemptCount: mail.attemptCount },
      data: { status: "pending", scheduledAt: new Date(), maxAttempts: mail.attemptCount + 3, lastError: null },
    });
    if (!count) throw new ApiError(409, "Delivery cannot be retried");
    await tx.automationDelivery.updateMany({ where: { companyId, emailOutboxId: mail.id, status: "failed", resolvedAt: null }, data: { status: "queued", lastError: null } });
    await audit(tx, auth, req, "status_change", "email_outbox", mail.id, { status: "pending", reason: "manual_retry", ruleId: d.ruleId });
    return { id, status: "queued" };
  });
};

const getStatus = async (auth) => {
  const { companyId } = auth;
  const [company, beat, deadJobs, queuedJobs] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId } }),
    prisma.workerHeartbeat.findFirst({ orderBy: { lastSeenAt: "desc" } }),
    prisma.job.count({ where: { companyId, status: "dead", finishedAt: { gte: new Date(Date.now() - 7 * 86400000) } } }),
    prisma.job.count({ where: { companyId, status: { in: ["queued", "running", "failed"] }, type: "automation.evaluate" } }),
  ]);
  let approvers = [];
  if (capabilitiesFor(auth).manageAutomation) {
    const ids = (await prisma.user.findMany({ where: { companyId, status: "active", deletedAt: null }, select: { id: true } })).map((x) => x.id);
    approvers = [...(await loadUsers(prisma, companyId, ids)).values()].filter(isLeader).map((x) => ({ id: x.userId, fullName: x.fullName }));
  }
  return {
    timezone: zoneOf(company),
    workerOnline: Boolean(beat && Date.now() - beat.lastSeenAt.getTime() < 90000),
    workerLastSeenAt: beat?.lastSeenAt || null,
    emailSimulated: getProvider().name === "console",
    deadJobs,
    queuedJobs,
    approvers,
  };
};

const PAGE = 30;
const NOTE_SELECT = { id: true, type: true, severity: true, title: true, body: true, linkPath: true, readAt: true, createdAt: true };
const NOTE_ORDER = [{ createdAt: "desc" }, { id: "desc" }];

/**
 * Unread rows come first, so older unread notifications stay reachable even when
 * newer read ones would otherwise fill the page. `offset` pages through the rest.
 */
const listNotifications = async ({ companyId, userId }, { offset = 0 } = {}) => {
  const where = { companyId, userId, resolvedAt: null };
  const [unread, read] = await Promise.all([
    prisma.notification.count({ where: { ...where, readAt: null } }),
    prisma.notification.count({ where: { ...where, readAt: { not: null } } }),
  ]);
  const items = [];
  if (offset < unread) {
    items.push(...(await prisma.notification.findMany({ where: { ...where, readAt: null }, orderBy: NOTE_ORDER, skip: offset, take: PAGE, select: NOTE_SELECT })));
  }
  if (items.length < PAGE) {
    items.push(
      ...(await prisma.notification.findMany({
        where: { ...where, readAt: { not: null } },
        orderBy: NOTE_ORDER,
        skip: Math.max(0, offset - unread),
        take: PAGE - items.length,
        select: NOTE_SELECT,
      }))
    );
  }
  return { items, unread, hasMore: offset + items.length < unread + read };
};

const markRead = async ({ companyId, userId }, id, req) => {
  return prisma.$transaction(async (tx) => {
    const n = await tx.notification.findFirst({ where: { companyId, userId, id } });
    if (!n) throw new ApiError(404, "Notification not found");
    const readAt = n.readAt || new Date();
    if (!n.readAt) await tx.notification.updateMany({ where: { companyId, userId, id, readAt: null }, data: { readAt } });
    await recordAuditLog({
      tx,
      companyId,
      actorUserId: userId,
      action: "update",
      entityType: "notification",
      entityId: id,
      details: { read: true, alreadyRead: Boolean(n.readAt) },
      ipAddress: req?.ip,
      userAgent: req?.get?.("user-agent"),
    });
    return { id, readAt };
  });
};

module.exports = { catalogue, listRules, createRule, updateRule, setTimezone, runNow, dryRun, listExecutions, listDeliveries, retryDelivery, getStatus, listNotifications, markRead };
