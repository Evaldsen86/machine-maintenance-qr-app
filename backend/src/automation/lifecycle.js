const env = require("../config/env");
const { prisma } = require("../lib/prisma");
const { cancelEmail } = require("../email/emailOutboxService");
const { renderReminder } = require("../email/templates/automationReminders");
const { isAdmin, isLeader } = require("../utils/timeEntryRoles");
const { isValidTimezone } = require("../jobs/schedule");
const { getRuleType, stepsFor, APPROVAL_PENDING } = require("./registry");
const { resolveRecipients } = require("../email/recipientResolver");

const entryInclude = {
  user: { select: { id: true, fullName: true } },
  machine: { select: { name: true, companyId: true } },
  task: { select: { title: true, companyId: true } },
};

const zoneOf = (company) => (isValidTimezone(company?.timezone) ? company.timezone : "UTC");

/** Active users of one company, shaped like req.auth. */
const loadUsers = async (db, companyId, ids) => {
  if (!ids.length) return new Map();
  const users = await db.user.findMany({
    where: { companyId, id: { in: ids }, status: "active", deletedAt: null },
    include: { userRoles: { where: { companyId, role: { companyId, deletedAt: null } }, include: { role: true } } },
  });
  return new Map(
    users.map((u) => [u.id, { userId: u.id, companyId, email: u.email.toLowerCase(), fullName: u.fullName, isCompanyAdmin: u.isCompanyAdmin, roles: u.userRoles.map((r) => r.role.code) }])
  );
};

const internalUsers = async (companyId, cfg) => {
  const found = await resolveRecipients(companyId, { userIds: cfg.userIds || [], roleCodes: cfg.roleCodes || [], externalEmails: [] });
  return [...(await loadUsers(prisma, companyId, found.map((r) => r.userId).filter(Boolean))).values()];
};

/** Resolve who may receive a step, using the rule's current configuration. */
const resolveAudience = async (def, companyId, step, onSkipped) => {
  if (def.audience(step.step) === "owner") return { owner: true };
  const users = await internalUsers(companyId, step.recipientConfig);
  const allowed = users.filter((u) => isLeader(u));
  if (onSkipped && allowed.length < users.length) onSkipped(users.length - allowed.length);
  return { allowed, fallback: await internalUsers(companyId, { roleCodes: ["admin"] }) };
};

const recipientsFor = async (db, def, companyId, step, audience, entry) => {
  if (audience.owner) return [...(await loadUsers(db, companyId, [entry.userId])).values()];
  const ok = (list) => list.filter((u) => mayReceive(def, step.step, u, entry));
  const primary = ok(audience.allowed);
  return primary.length ? primary : ok(audience.fallback);
};

const mayReceive = (def, step, user, entry) => {
  if (!user) return false;
  if (def.audience(step) === "owner") return user.userId === entry.userId;
  if (!isLeader(user)) return false;
  // Leaders cannot approve their own time.
  return !(def.ruleType === APPROVAL_PENDING && user.userId === entry.userId && !isAdmin(user));
};

const stillOpen = (def, entry, delivery) => def.isOpen(entry) && def.occurrenceKey(entry) === delivery.occurrenceKey;

const toItem = (e) => ({
  employeeName: e.user?.fullName || "Medarbejder",
  startTime: new Date(e.startTime).toISOString(),
  durationMinutes: e.durationMinutes,
  machineName: e.machine?.companyId === e.companyId ? e.machine.name : null,
  taskTitle: e.task?.companyId === e.companyId ? e.task.title : null,
});

const buildMessage = (def, step, entries, timezone) =>
  renderReminder({
    kind: def.kind(step.step),
    items: entries.map(toItem),
    thresholdHours: step.afterHours,
    timezone,
    actionUrl: `${env.appPublicUrl}/dashboard`,
  });

const loadEntries = async (db, companyId, ids) =>
  new Map((await db.timeEntry.findMany({ where: { companyId, id: { in: ids } }, include: entryInclude })).map((e) => [e.id, e]));

/** Recheck rule, subjects and recipient immediately before an email leaves. */
const prepareForDispatch = async (row) => {
  const { companyId } = row;
  const deliveries = await prisma.automationDelivery.findMany({
    where: { companyId, emailOutboxId: row.id },
    include: { rule: true },
    orderBy: { createdAt: "asc" },
  });
  if (!deliveries.length) return { cancel: "no_delivery" };
  const { rule } = deliveries[0];
  const def = getRuleType(rule.ruleType);
  if (!def || !rule.enabled || rule.archivedAt || !rule.emailEnabled) return { cancel: "rule_disabled" };
  const step = stepsFor(rule).find((s) => s.step === deliveries[0].step);
  if (!step) return { cancel: "step_removed" };

  const user = (await loadUsers(prisma, companyId, [row.recipientUserId].filter(Boolean))).get(row.recipientUserId);
  if (!user) return { cancel: "recipient_inactive" };
  // Recipients can change while mail waits in the queue or for a retry.
  const audience = await resolveAudience(def, companyId, step);

  const entries = await loadEntries(prisma, companyId, deliveries.map((d) => d.entityId));
  const live = [];
  const stale = [];
  for (const d of deliveries) {
    const e = entries.get(d.entityId);
    if (d.status !== "cancelled" && !d.resolvedAt && stillOpen(def, e, d)) {
      const current = await recipientsFor(prisma, def, companyId, step, audience, e);
      if (current.some((u) => u.userId === user.userId)) live.push(e);
      else stale.push({ id: d.id, reason: "recipient_removed" });
    } else stale.push({ id: d.id, reason: "resolved" });
  }
  if (!live.length) return { cancel: stale.every((x) => x.reason === "recipient_removed") ? "recipient_removed" : "resolved" };
  if (!stale.length && user.email === row.recipientEmail) return { row };

  for (const { id, reason } of stale) {
    await prisma.automationDelivery.updateMany({
      where: { companyId, id, status: { not: "cancelled" } },
      data: { status: "cancelled", lastError: reason, resolvedAt: new Date() },
    });
  }
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  const msg = buildMessage(def, step, live, zoneOf(company));
  const updated = await prisma.emailOutbox.update({
    where: { id: row.id },
    data: { subject: msg.subject, bodyText: msg.text, bodyHtml: msg.html, recipientEmail: user.email },
  });
  return { row: updated };
};

/** Close the shared email or notification once none of its subjects remain open. */
const closeEmptyGroups = async (tx, companyId, closed, now, reason) => {
  const outboxIds = [...new Set(closed.map((d) => d.emailOutboxId).filter(Boolean))];
  const notificationIds = [...new Set(closed.map((d) => d.notificationId).filter(Boolean))];
  for (const id of outboxIds) {
    if (!(await tx.automationDelivery.count({ where: { companyId, emailOutboxId: id, resolvedAt: null } }))) {
      await cancelEmail(id, companyId, reason, tx);
    }
  }
  for (const id of notificationIds) {
    if (!(await tx.automationDelivery.count({ where: { companyId, notificationId: id, resolvedAt: null } }))) {
      await tx.notification.updateMany({ where: { companyId, id, resolvedAt: null }, data: { resolvedAt: now } });
    }
  }
};

// The dispatcher locks outbox rows before deliveries; take the same order.
const lockOutbox = async (tx, companyId, deliveries) => {
  const ids = [...new Set(deliveries.map((d) => d.emailOutboxId).filter(Boolean))];
  if (ids.length) await tx.$queryRaw`SELECT id FROM email_outbox WHERE company_id = ${companyId}::uuid AND id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
};

const closeDeliveries = async (tx, companyId, deliveries, now, reason = "resolved") => {
  if (!deliveries.length) return;
  await lockOutbox(tx, companyId, deliveries);
  const ids = deliveries.map((d) => d.id);
  await tx.automationDelivery.updateMany({ where: { companyId, id: { in: ids }, status: { in: ["pending", "queued"] } }, data: { status: "cancelled", lastError: reason } });
  await tx.automationDelivery.updateMany({ where: { companyId, id: { in: ids } }, data: { resolvedAt: now } });
  await closeEmptyGroups(tx, companyId, deliveries, now, reason);
};

/** Called inside the time entry transaction after any change. */
const resolveForEntry = async (tx, entry, now = new Date()) => {
  const { companyId } = entry;
  const open = await tx.automationDelivery.findMany({
    where: { companyId, entityType: "time_entry", entityId: entry.id, resolvedAt: null },
    include: { rule: { select: { ruleType: true } } },
  });
  const closed = open.filter((d) => {
    const def = getRuleType(d.rule.ruleType);
    return def && !stillOpen(def, entry, d);
  });
  await closeDeliveries(tx, companyId, closed, now);
  if (closed.length) {
    await tx.job.updateMany({
      where: { companyId, type: "automation.escalate", status: { in: ["queued", "failed"] }, payload: { path: ["entityId"], equals: entry.id } },
      data: { status: "canceled", finishedAt: now },
    });
  }
};

/** Safety net for changes made outside timeEntryService. */
const reconcileRule = async (companyId, rule, now = new Date()) => {
  const def = getRuleType(rule.ruleType);
  const open = await prisma.automationDelivery.findMany({ where: { companyId, ruleId: rule.id, resolvedAt: null } });
  if (!open.length) return 0;
  const entries = await loadEntries(prisma, companyId, [...new Set(open.map((d) => d.entityId))]);
  const closed = open.filter((d) => !stillOpen(def, entries.get(d.entityId), d));
  if (closed.length) await prisma.$transaction((tx) => closeDeliveries(tx, companyId, closed, now), { timeout: 30000 });
  return closed.length;
};

/** Withdraw unsent work when a rule is turned off. */
const withdrawUnsent = async (tx, companyId, ruleId, now = new Date()) => {
  const unsent = await tx.automationDelivery.findMany({ where: { companyId, ruleId, status: { in: ["pending", "queued"] } } });
  if (unsent.length) {
    await lockOutbox(tx, companyId, unsent);
    // Free the dedup keys so the reminder can still go out if the rule is re-enabled.
    for (const d of unsent) {
      await tx.automationDelivery.updateMany({ where: { id: d.id, status: { in: ["pending", "queued"] } }, data: { status: "cancelled", lastError: "rule_disabled", resolvedAt: now, dedupKey: `${d.dedupKey}:withdrawn:${d.id}` } });
    }
    await closeEmptyGroups(tx, companyId, unsent, now, "rule_disabled");
  }
  await tx.job.updateMany({
    where: { companyId, type: { in: ["automation.evaluate", "automation.escalate"] }, status: { in: ["queued", "failed"] }, payload: { path: ["ruleId"], equals: ruleId } },
    data: { status: "canceled", finishedAt: now },
  });
  await tx.automationExecution.updateMany({
    where: { companyId, ruleId, status: "queued" },
    data: { status: "skipped", finishedAt: now, result: { reason: "rule_disabled" } },
  });
};

module.exports = { entryInclude, zoneOf, loadUsers, mayReceive, resolveAudience, recipientsFor, buildMessage, prepareForDispatch, resolveForEntry, reconcileRule, withdrawUnsent };
