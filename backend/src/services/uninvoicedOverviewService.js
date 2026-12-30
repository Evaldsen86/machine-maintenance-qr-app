const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { money } = require("../utils/invoiceCalc");
const { capabilitiesFor } = require("../utils/accessControl");
const { recordAuditLog, auditMeta } = require("./auditLogService");
const invoiceService = require("./invoiceService");
const { enqueueEmail } = require("../email/emailOutboxService");
const { renderUninvoicedReminder } = require("../email/templates/uninvoicedReminder");
const env = require("../config/env");
const {
  DELAY_REASONS,
  ageDays,
  ageBucket,
  dueReminderDays,
  uninvoicedReminderKey,
  emptyBuckets,
} = require("../utils/uninvoicedAge");

const SYSTEM_AUTH = { roles: [], permissions: [], isCompanyAdmin: false };

const requireRead = (auth) => {
  if (!capabilitiesFor(auth).readInvoices) throw new ApiError(403, "Insufficient permission");
};
const requireManage = (auth) => {
  if (!capabilitiesFor(auth).manageInvoices) throw new ApiError(403, "Insufficient permission");
};

const sourceKindOf = (row) => row.sourceKind || (row.saleLineId || row.source?.saleLineId ? "sale_line" : "billable_item");

const delayKey = (kind, id) => `${kind}:${id}`;

const latestDelays = async (companyId) => {
  const rows = await prisma.uninvoicedDelay.findMany({
    where: { companyId },
    include: { actor: { select: { id: true, fullName: true } } },
    orderBy: { recordedAt: "desc" },
  });
  const latest = new Map();
  for (const row of rows) {
    const key = delayKey(row.sourceKind, row.sourceId);
    if (latest.has(key)) continue;
    latest.set(key, {
      id: row.id,
      reason: row.reason,
      note: row.note,
      actorUserId: row.actorUserId,
      actorName: row.actor?.fullName || null,
      recordedAt: row.recordedAt,
    });
  }
  return latest;
};

const decorateSources = async (companyId, sources, now) => {
  const delays = await latestDelays(companyId);
  return sources.map((row) => {
    const kind = sourceKindOf(row);
    const days = ageDays(row.approvedAt, now);
    const delay = delays.get(delayKey(kind, row.id)) || null;
    return {
      ...row,
      sourceKind: kind,
      ageDays: days,
      ageBucket: ageBucket(days),
      delay,
    };
  });
};

const summarize = (items) => {
  const buckets = emptyBuckets();
  let totalAmount = 0;
  for (const item of items) {
    const amount = money(item.amount);
    totalAmount = money(totalAmount + amount);
    const bucket = buckets[item.ageBucket] || buckets["14_plus"];
    bucket.count += 1;
    bucket.totalAmount = money(bucket.totalAmount + amount);
  }
  return { count: items.length, totalAmount, buckets };
};

const listOpenSources = async (companyId, auth, req, now = new Date()) => {
  const open = await invoiceService.listOpenUninvoicedSources(companyId, auth || SYSTEM_AUTH, req);
  return decorateSources(companyId, open, now);
};

const getOverview = async (auth, req, now = new Date()) => {
  requireRead(auth);
  const items = await listOpenSources(auth.companyId, auth, req, now);
  return { ...summarize(items), items };
};

const recordDelay = async (auth, sourceId, body, req) => {
  requireManage(auth);
  const reason = body?.reason;
  const note = typeof body?.note === "string" ? body.note.trim() : "";
  if (!DELAY_REASONS.includes(reason)) throw new ApiError(400, "Ugyldig forsinkelsesårsag");
  if (note.length > 2000) throw new ApiError(400, "Noten er for lang");

  await invoiceService.listOpenUninvoicedSources(auth.companyId, auth, req);

  const recordedAt = new Date();
  return prisma.$transaction(async (tx) => {
    const open = await invoiceService.lockOpenUninvoicedSource(tx, auth.companyId, sourceId);
    if (!open) throw new ApiError(409, "Kilden er ikke åben og ufaktureret");
    const sourceKind = open.sourceKind;
    const row = await tx.uninvoicedDelay.create({
      data: {
        companyId: auth.companyId,
        sourceKind,
        sourceId,
        reason,
        note: note || null,
        actorUserId: auth.userId,
        recordedAt,
      },
      include: { actor: { select: { id: true, fullName: true } } },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "uninvoiced_delay",
      entityId: row.id,
      details: {
        sourceKind,
        sourceId,
        reason,
        note: note || null,
      },
      ...auditMeta(req),
    });
    return {
      id: row.id,
      sourceKind,
      sourceId,
      reason: row.reason,
      note: row.note,
      actorUserId: row.actorUserId,
      actorName: row.actor?.fullName || null,
      recordedAt: row.recordedAt,
    };
  }, { timeout: 20000 });
};

const invoiceManagers = async (companyId) => {
  const users = await prisma.user.findMany({
    where: { companyId, deletedAt: null, status: "active" },
    select: {
      id: true,
      email: true,
      isCompanyAdmin: true,
      userRoles: { select: { role: { select: { code: true, deletedAt: true } } } },
    },
  });
  return users.filter((user) => {
    const roles = (user.userRoles || [])
      .filter((row) => !row.role?.deletedAt)
      .map((row) => row.role.code);
    return capabilitiesFor({ isCompanyAdmin: user.isCompanyAdmin, roles, permissions: [] }).manageInvoices;
  });
};

const runRemindersForCompany = async (companyId, now = new Date()) => {
  const sources = await listOpenSources(companyId, SYSTEM_AUTH, null, now);
  const recipients = await invoiceManagers(companyId);
  const actionUrl = `${env.appPublicUrl}/invoices`;
  let sent = 0;
  let skipped = 0;

  for (const source of sources) {
    for (const thresholdDays of dueReminderDays(source.ageDays)) {
      const reminderKey = uninvoicedReminderKey({
        companyId,
        sourceKind: source.sourceKind,
        sourceId: source.id,
        thresholdDays,
      });
      try {
        const created = await prisma.$transaction(async (tx) => {
          const stillOpen = await invoiceService.lockOpenUninvoicedSource(tx, companyId, source.id);
          if (!stillOpen) return null;
          const [row] = await tx.uninvoicedReminder.createManyAndReturn({
            skipDuplicates: true,
            data: [
              {
                companyId,
                sourceKind: source.sourceKind,
                sourceId: source.id,
                thresholdDays,
                sentAt: now,
              },
            ],
          });
          if (!row) return null;
          for (const recipient of recipients) {
            if (!recipient.email) continue;
            const message = renderUninvoicedReminder({
              thresholdDays,
              description: source.description,
              customerName: source.customerName,
              amount: source.amount,
              ageDays: source.ageDays,
              actionUrl,
            });
            await enqueueEmail({
              tx,
              companyId,
              notificationType: "uninvoiced_work_reminder",
              entityType: source.sourceKind,
              entityId: source.id,
              recipientEmail: recipient.email,
              recipientUserId: recipient.id,
              subject: message.subject,
              bodyText: message.text,
              bodyHtml: message.html,
              templateData: {
                thresholdDays,
                sourceId: source.id,
                reminderKey,
              },
              idempotencyKey: `${reminderKey}:${recipient.id}`,
              source: "system",
              scheduledAt: now,
            });
          }
          await recordAuditLog({
            tx,
            companyId,
            action: "create",
            entityType: "uninvoiced_reminder",
            entityId: row.id,
            details: {
              sourceKind: source.sourceKind,
              sourceId: source.id,
              thresholdDays,
              reminderKey,
              recipientCount: recipients.length,
            },
          });
          return row;
        }, { timeout: 20000 });
        if (created) sent += 1;
        else skipped += 1;
      } catch (err) {
        if (err?.code === "P2002") {
          skipped += 1;
          continue;
        }
        throw err;
      }
    }
  }

  return { sent, skipped, sources: sources.length, recipients: recipients.length };
};

module.exports = {
  getOverview,
  recordDelay,
  runRemindersForCompany,
  listOpenSources,
  invoiceManagers,
};
