const { prisma } = require("../lib/prisma");
const { enqueueEmail } = require("../email/emailOutboxService");
const { resolveRecipients } = require("../email/recipientResolver");
const { recordAuditLog } = require("../services/auditLogService");
const { isLeader } = require("../utils/timeEntryRoles");
const { enqueueJob, assertLease, PermanentJobError } = require("../jobs/queue");
const { getRuleType, ruleConfigSchema, stepsFor, dueAt, isDue, deliveryKey, candidateWhere } = require("./registry");
const { entryInclude, zoneOf, loadUsers, mayReceive, buildMessage, reconcileRule, withdrawUnsent } = require("./lifecycle");

const MAX_DELIVERIES_PER_RUN = 500;
const PAUSE_AFTER_FAILURES = 5;
const scheduleKey = (ruleId) => `automation:${ruleId}`;
const maxAttemptsOf = (rule) => Math.min(5, Math.max(1, Number(rule?.retryPolicy?.maxAttempts) || 3));

const configOf = (r) => ({
  enabled: r.enabled,
  conditions: r.conditions,
  schedule: r.schedule,
  recipientConfig: r.recipientConfig,
  emailEnabled: r.emailEnabled,
  inAppEnabled: r.inAppEnabled,
  escalation: r.escalation,
});

const internalUsers = async (companyId, cfg) => {
  const found = await resolveRecipients(companyId, { userIds: cfg.userIds || [], roleCodes: cfg.roleCodes || [], externalEmails: [] });
  return [...(await loadUsers(prisma, companyId, found.map((r) => r.userId).filter(Boolean))).values()];
};

const bump = (stats, reason, n = 1) => {
  stats.skipped += n;
  stats.reasons[reason] = (stats.reasons[reason] || 0) + n;
};

/** Resolve who may receive each step, once per run. */
const resolveAudience = async (def, companyId, step, stats) => {
  if (def.audience(step.step) === "owner") return { owner: true };
  const users = await internalUsers(companyId, step.recipientConfig);
  const allowed = users.filter((u) => isLeader(u));
  if (allowed.length < users.length) bump(stats, "recipient_not_permitted", users.length - allowed.length);
  const fallback = await internalUsers(companyId, { roleCodes: ["admin"] });
  return { allowed, fallback };
};

const recipientsFor = async (tx, def, companyId, step, audience, entry) => {
  if (audience.owner) return [...(await loadUsers(tx, companyId, [entry.userId])).values()];
  const ok = (list) => list.filter((u) => mayReceive(def, step.step, u, entry));
  const primary = ok(audience.allowed);
  return primary.length ? primary : ok(audience.fallback);
};

/**
 * Deliver one step for a group of subjects in a single transaction.
 * Individual mode passes one entry; digest mode passes many.
 */
const deliverGroup = async (ctx, step, audience, ids) => {
  const { job, def, companyId, execution, timezone, now } = ctx;
  return prisma.$transaction(
    async (tx) => {
      await assertLease(tx, job);
      // Serialize runs of one rule and block concurrent edits or disabling.
      await tx.$queryRaw`SELECT id FROM automation_rules WHERE company_id = ${companyId}::uuid AND id = ${ctx.rule.id}::uuid FOR UPDATE`;
      const rule = await tx.automationRule.findFirst({ where: { companyId, id: ctx.rule.id } });
      if (!rule?.enabled || rule.archivedAt) return { aborted: "rule_disabled" };
      if (rule.version !== ctx.rule.version) return { aborted: "rule_changed" };

      await tx.$queryRaw`SELECT id FROM time_entries WHERE company_id = ${companyId}::uuid AND id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
      const entries = await tx.timeEntry.findMany({ where: { companyId, id: { in: ids } }, include: entryInclude, orderBy: def.orderBy });
      const channels = [rule.inAppEnabled && "in_app", rule.emailEnabled && "email"].filter(Boolean);

      const out = { delivered: 0, skips: [], escalate: [] };
      const byRecipient = new Map();
      for (const entry of entries) {
        if (!isDue(def, entry, step, now)) {
          out.skips.push("resolved");
          continue;
        }
        if (step.step === "initial") out.escalate.push(entry);
        const users = await recipientsFor(tx, def, companyId, step, audience, entry);
        if (!users.length) out.skips.push("no_recipient");
        for (const user of users) {
          for (const channel of channels) {
            const base = { ruleId: rule.id, entityId: entry.id, occurrenceKey: def.occurrenceKey(entry), step: step.step, channel, recipientKey: user.userId };
            const [delivery] = await tx.automationDelivery.createManyAndReturn({
              skipDuplicates: true,
              data: [{ ...base, companyId, executionId: execution.id, entityType: "time_entry", recipientUserId: user.userId, dedupKey: deliveryKey(base) }],
            });
            if (!delivery) {
              out.skips.push("duplicate");
              continue;
            }
            const k = `${user.userId}:${channel}`;
            if (!byRecipient.has(k)) byRecipient.set(k, { user, channel, entries: [], deliveries: [] });
            byRecipient.get(k).entries.push(entry);
            byRecipient.get(k).deliveries.push(delivery);
          }
        }
      }

      for (const { user, channel, entries: list, deliveries } of byRecipient.values()) {
        const msg = buildMessage(def, step, list, timezone);
        const key = `automation:${deliveries[0].id}`;
        const entityId = list.length === 1 ? list[0].id : null;
        const where = { companyId, id: { in: deliveries.map((d) => d.id) } };
        if (channel === "in_app") {
          const n = await tx.notification.create({
            data: { companyId, userId: user.userId, type: rule.ruleType, severity: step.severity, title: msg.title, body: msg.body, entityType: "time_entry", entityId, dedupKey: key },
          });
          await tx.automationDelivery.updateMany({ where, data: { status: "delivered", attemptCount: 1, notificationId: n.id } });
        } else {
          const mail = await enqueueEmail({
            tx,
            companyId,
            source: "automation",
            notificationType: rule.ruleType,
            entityType: "time_entry",
            entityId,
            recipientEmail: user.email,
            recipientUserId: user.userId,
            subject: msg.subject,
            bodyText: msg.text,
            bodyHtml: msg.html,
            templateData: { ruleId: rule.id, executionId: execution.id, step: step.step, count: list.length },
            idempotencyKey: key,
            scheduledAt: now,
          });
          await tx.automationDelivery.updateMany({ where, data: { status: "queued", emailOutboxId: mail.id } });
        }
        await recordAuditLog({
          tx,
          companyId,
          action: "create",
          entityType: "automation_delivery",
          entityId: deliveries[0].id,
          details: { ruleId: rule.id, executionId: execution.id, step: step.step, channel, recipientUserId: user.userId, count: list.length },
        });
        out.delivered += deliveries.length;
      }

      for (const entry of out.escalate) {
        for (const later of ctx.steps.slice(1)) {
          const at = dueAt(def, entry, later);
          if (at <= now) continue; // handled in this run
          await enqueueJob(
            {
              companyId,
              type: "automation.escalate",
              payload: { ruleId: rule.id, entityId: entry.id, step: later.step },
              idempotencyKey: `escalate:${rule.id}:v${rule.version}:${entry.id}:${later.step}`,
              runAt: at,
              maxAttempts: maxAttemptsOf(rule),
            },
            tx
          );
        }
      }
      return out;
    },
    { timeout: 60000, maxWait: 15000 }
  );
};

const run = async (job, now = new Date()) => {
  const { companyId } = job;
  const { ruleId, entityId, triggerKind } = job.payload || {};
  if (!ruleId) throw new PermanentJobError("Missing ruleId");
  const rule = await prisma.automationRule.findFirst({ where: { companyId, id: ruleId } });
  if (!rule) throw new PermanentJobError("Rule not found for this company");

  const kind = job.type === "automation.escalate" ? "escalation" : triggerKind === "manual" ? "manual" : "schedule";
  const dedupKey = `${rule.id}:${job.idempotencyKey}`;
  const existing = await prisma.automationExecution.findUnique({ where: { companyId_dedupKey: { companyId, dedupKey } } });
  if (existing && ["succeeded", "skipped"].includes(existing.status)) return { executionId: existing.id, status: existing.status };

  const execution = await prisma.automationExecution.upsert({
    where: { companyId_dedupKey: { companyId, dedupKey } },
    create: { companyId, ruleId: rule.id, ruleVersion: rule.version, ruleSnapshot: configOf(rule), jobId: job.id, triggerKind: kind, scheduledFor: job.scheduledFor, dedupKey, status: "running", startedAt: now, attemptCount: job.attempts },
    update: { ruleVersion: rule.version, ruleSnapshot: configOf(rule), status: "running", startedAt: now, attemptCount: job.attempts, finishedAt: null },
  });
  const close = (data) =>
    prisma.$transaction(async (tx) => {
      await assertLease(tx, job);
      await tx.automationExecution.update({ where: { id: execution.id }, data: { ...data, finishedAt: new Date(Math.max(Date.now(), now.getTime())) } });
      if (data.status === "succeeded") await tx.automationRule.updateMany({ where: { companyId, id: rule.id, consecutiveFailures: { gt: 0 } }, data: { consecutiveFailures: 0 } });
      return { executionId: execution.id, status: data.status, delivered: data.deliveredCount || 0 };
    });

  if (!rule.enabled || rule.archivedAt) return close({ status: "skipped", result: { reason: "rule_disabled" } });
  const def = getRuleType(rule.ruleType);
  if (!def) throw new PermanentJobError(`Unknown rule type ${rule.ruleType}`);
  if (!ruleConfigSchema(def).safeParse(configOf(rule)).success) throw new PermanentJobError("Invalid rule configuration");

  const company = await prisma.company.findUnique({ where: { id: companyId } });
  await reconcileRule(companyId, rule, now);

  const steps = stepsFor(rule);
  const ctx = { job, def, rule, companyId, execution, steps, timezone: zoneOf(company), now };
  const candidates = await prisma.timeEntry.findMany({
    where: { ...candidateWhere(def, companyId, rule, now), ...(kind === "escalation" ? { id: entityId } : {}) },
    orderBy: def.orderBy,
    select: { id: true, status: true, startTime: true, endTime: true, submittedAt: true, createdAt: true, deletedAt: true },
  });

  const stats = { delivered: 0, skipped: 0, reasons: {} };
  const errors = [];
  let aborted = null;
  const active = kind === "escalation" ? steps.filter((s) => s.step === job.payload.step) : steps;
  if (kind === "escalation" && (!active.length || !candidates.some((c) => isDue(def, c, active[0], now)))) {
    return close({ status: "skipped", result: { reason: active.length ? "resolved_or_not_due" : "step_removed" } });
  }

  for (const step of active) {
    const due = candidates.filter((c) => isDue(def, c, step, now)).map((c) => c.id);
    if (!due.length || aborted) continue;
    const audience = await resolveAudience(def, companyId, step, stats);
    const size = def.deliveryMode === "digest" ? 500 : 1;
    const groups = [];
    for (let i = 0; i < due.length; i += size) groups.push(due.slice(i, i + size));
    for (const [i, ids] of groups.entries()) {
      if (stats.delivered >= MAX_DELIVERIES_PER_RUN) {
        bump(stats, "run_limit", groups.length - i);
        break;
      }
      try {
        const out = await deliverGroup(ctx, step, audience, ids);
        if (out.aborted) {
          aborted = out.aborted;
          break;
        }
        stats.delivered += out.delivered;
        out.skips.forEach((r) => bump(stats, r));
      } catch (err) {
        if (err.leaseLost) throw err;
        errors.push(err);
      }
    }
  }

  // Count from the table so deliveries made by an earlier attempt are included.
  const deliveredCount = await prisma.automationDelivery.count({ where: { companyId, executionId: execution.id } });
  const counts = { matchedCount: candidates.length, deliveredCount, skippedCount: stats.skipped, result: { skipReasons: stats.reasons, errors: errors.length, ...(aborted ? { reason: aborted } : {}) } };
  if (errors.length) {
    await prisma.automationExecution.updateMany({ where: { companyId, id: execution.id }, data: { ...counts, status: "partial" } });
    throw errors[0];
  }
  if (aborted === "rule_changed") throw new Error("Rule changed during the run");
  return close({ ...counts, status: aborted && !deliveredCount ? "skipped" : "succeeded", lastError: null });
};

/** Runs in the transaction that records a failed job attempt. */
const onJobFailure = async (tx, job, { dead, lastError, now }) => {
  const { companyId } = job;
  const ruleId = job.payload?.ruleId;
  if (!job.type.startsWith("automation.") || !ruleId) return;
  const rule = await tx.automationRule.findFirst({ where: { companyId, id: ruleId } });
  if (!rule) return;
  const dedupKey = `${rule.id}:${job.idempotencyKey}`;
  const status = dead ? "failed" : "queued";
  await tx.automationExecution.upsert({
    where: { companyId_dedupKey: { companyId, dedupKey } },
    create: { companyId, ruleId, ruleVersion: rule.version, ruleSnapshot: configOf(rule), jobId: job.id, triggerKind: job.type === "automation.escalate" ? "escalation" : job.payload.triggerKind || "schedule", scheduledFor: job.scheduledFor, dedupKey, status, lastError, attemptCount: job.attempts, finishedAt: dead ? now : null },
    update: { status, lastError, attemptCount: job.attempts, finishedAt: dead ? now : null },
  });
  if (!dead) return;

  const admins = await tx.user.findMany({
    where: { companyId, status: "active", deletedAt: null, OR: [{ isCompanyAdmin: true }, { userRoles: { some: { companyId, role: { code: "admin", deletedAt: null } } } }] },
    select: { id: true },
  });
  const failures = rule.consecutiveFailures + 1;
  const pause = failures >= PAUSE_AFTER_FAILURES && rule.enabled;
  await tx.automationRule.update({ where: { id: rule.id }, data: { consecutiveFailures: failures, ...(pause ? { enabled: false, version: { increment: 1 } } : {}) } });
  if (pause) {
    await tx.jobSchedule.updateMany({ where: { companyId, key: scheduleKey(rule.id) }, data: { enabled: false } });
    await withdrawUnsent(tx, companyId, rule.id, now);
    await recordAuditLog({ tx, companyId, action: "update", entityType: "automation_rule", entityId: rule.id, details: { enabled: false, reason: "repeated_failures", jobId: job.id } });
  }
  await tx.notification.createMany({
    skipDuplicates: true,
    data: admins.map((a) => ({
      companyId,
      userId: a.id,
      type: "automation.failed",
      severity: "critical",
      title: pause ? "Automatisering sat på pause" : "Automatisering fejlede",
      body: pause ? `"${rule.name}" fejlede flere gange i træk og er slået fra.` : `"${rule.name}" kunne ikke køre.`,
      entityType: "automation_rule",
      entityId: rule.id,
      linkPath: "/automation",
      dedupKey: `job-dead:${job.id}:${a.id}`,
    })),
  });
};

module.exports = { run, onJobFailure, configOf, scheduleKey, maxAttemptsOf, internalUsers };
