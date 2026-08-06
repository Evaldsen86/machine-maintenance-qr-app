const { prisma } = require("../lib/prisma");
const { recordAuditLog } = require("../services/auditLogService");
const env = require("../config/env");

const backoffMs = (attemptCount) => {
  if (attemptCount <= 1) return 60 * 1000;
  if (attemptCount === 2) return 5 * 60 * 1000;
  return 30 * 60 * 1000;
};

/**
 * Insert outbox rows; skip duplicates via unique idempotency_key.
 * @returns {Promise<Array>} created rows (empty if all duplicates)
 */
const enqueueEmail = async ({
  companyId,
  notificationType,
  entityType,
  entityId,
  recipientEmail,
  recipientUserId,
  subject,
  bodyText,
  bodyHtml,
  templateData,
  idempotencyKey,
  actorUserId,
  auditContext,
}) => {
  try {
    const row = await prisma.emailOutbox.create({
      data: {
        companyId,
        notificationType,
        entityType,
        entityId: entityId || null,
        recipientEmail: recipientEmail.toLowerCase(),
        recipientUserId: recipientUserId || null,
        subject,
        bodyText,
        bodyHtml: bodyHtml || null,
        templateData: templateData || undefined,
        status: "pending",
        scheduledAt: new Date(),
        maxAttempts: env.email.maxAttempts,
        idempotencyKey,
      },
    });

    await recordAuditLog({
      companyId,
      actorUserId: actorUserId || null,
      action: "create",
      entityType: "email_outbox",
      entityId: row.id,
      details: {
        notificationType,
        relatedEntityType: entityType,
        relatedEntityId: entityId,
        recipientEmail: row.recipientEmail,
        idempotencyKey,
      },
      ...(auditContext || {}),
    });

    return row;
  } catch (err) {
    if (err && err.code === "P2002") {
      return null;
    }
    throw err;
  }
};

/**
 * Claim due outbox rows for processing (pending, or failed with retries left).
 */
const claimDueEmails = async (limit = 20) => {
  const now = new Date();
  const candidates = await prisma.emailOutbox.findMany({
    where: {
      scheduledAt: { lte: now },
      OR: [
        { status: "pending" },
        {
          status: "failed",
          // Prisma can't compare columns easily; filter in JS after fetch
        },
      ],
    },
    orderBy: { scheduledAt: "asc" },
    take: limit * 3,
  });

  const due = candidates.filter((row) => {
    if (row.status === "pending") return true;
    if (row.status === "failed" && row.attemptCount < row.maxAttempts) return true;
    return false;
  }).slice(0, limit);

  const claimed = [];
  for (const row of due) {
    const updated = await prisma.emailOutbox.updateMany({
      where: {
        id: row.id,
        status: row.status,
        attemptCount: row.attemptCount,
      },
      data: {
        status: "processing",
        attemptCount: { increment: 1 },
      },
    });
    if (updated.count === 1) {
      const fresh = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
      if (fresh) claimed.push(fresh);
    }
  }
  return claimed;
};

const markSent = async (row, messageId, actorUserId = null) => {
  const updated = await prisma.emailOutbox.update({
    where: { id: row.id },
    data: {
      status: "sent",
      sentAt: new Date(),
      providerMessageId: messageId || null,
      lastError: null,
    },
  });

  await recordAuditLog({
    companyId: row.companyId,
    actorUserId,
    action: "export",
    entityType: "email_outbox",
    entityId: row.id,
    details: {
      notificationType: row.notificationType,
      recipientEmail: row.recipientEmail,
      status: "sent",
      providerMessageId: messageId || null,
      attemptCount: updated.attemptCount,
    },
  });

  return updated;
};

const markFailed = async (row, errorMessage, actorUserId = null) => {
  const attempts = row.attemptCount;
  const exhausted = attempts >= row.maxAttempts;
  const nextSchedule = exhausted ? row.scheduledAt : new Date(Date.now() + backoffMs(attempts));

  const updated = await prisma.emailOutbox.update({
    where: { id: row.id },
    data: {
      status: "failed",
      lastError: String(errorMessage || "Unknown error").slice(0, 2000),
      scheduledAt: nextSchedule,
    },
  });

  await recordAuditLog({
    companyId: row.companyId,
    actorUserId,
    action: "status_change",
    entityType: "email_outbox",
    entityId: row.id,
    details: {
      notificationType: row.notificationType,
      recipientEmail: row.recipientEmail,
      status: "failed",
      exhausted,
      attemptCount: attempts,
      lastError: updated.lastError,
    },
  });

  return updated;
};

const cancelEmail = async (id, companyId, reason) => {
  return prisma.emailOutbox.updateMany({
    where: { id, companyId, status: { in: ["pending", "failed"] } },
    data: { status: "cancelled", lastError: reason || "cancelled" },
  });
};

module.exports = {
  enqueueEmail,
  claimDueEmails,
  markSent,
  markFailed,
  cancelEmail,
  backoffMs,
};
