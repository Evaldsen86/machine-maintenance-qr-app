const { prisma } = require("../lib/prisma");
const { recordAuditLog } = require("../services/auditLogService");
const env = require("../config/env");

const backoffMs = (attemptCount) => {
  if (attemptCount <= 1) return 60 * 1000;
  if (attemptCount === 2) return 5 * 60 * 1000;
  return 30 * 60 * 1000;
};

/**
 * Whether an outbox row is eligible to be claimed (JS-side filter / docs helper).
 * Atomic claim uses equivalent SQL predicates + FOR UPDATE SKIP LOCKED.
 */
const isClaimCandidate = (row, opts = {}) => {
  const now = opts.now || new Date();
  const staleMs = opts.staleMs != null ? opts.staleMs : env.email.processingStaleMs;
  const staleBefore = opts.staleBefore || new Date(now.getTime() - staleMs);

  if (new Date(row.scheduledAt).getTime() > now.getTime()) return false;

  if (row.status === "pending") return true;

  if (row.status === "failed") {
    return row.attemptCount < row.maxAttempts;
  }

  if (row.status === "processing") {
    return new Date(row.updatedAt).getTime() <= staleBefore.getTime();
  }

  return false;
};

/**
 * Insert outbox rows; skip duplicates via unique idempotency_key.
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
 * Atomically claim due outbox rows using PostgreSQL row locks:
 * SELECT … FOR UPDATE SKIP LOCKED, then update status/attemptCount in the
 * same transaction so concurrent workers cannot claim the same row.
 *
 * @returns {Promise<Array>} claimed rows with incremented attemptCount
 */
const claimDueEmails = async (limit = 20, client = prisma) => {
  const take = Math.max(1, Math.min(Number(limit) || 20, 100));
  const staleMs = env.email.processingStaleMs;

  return client.$transaction(
    async (tx) => {
      // Lock eligible rows; SKIP LOCKED lets other workers take the rest.
      const locked = await tx.$queryRaw`
        SELECT id
        FROM email_outbox
        WHERE scheduled_at <= NOW()
          AND (
            status = CAST('pending' AS "EmailOutboxStatus")
            OR (
              status = CAST('failed' AS "EmailOutboxStatus")
              AND attempt_count < max_attempts
            )
            OR (
              status = CAST('processing' AS "EmailOutboxStatus")
              AND updated_at <= NOW() - (${staleMs}::int * INTERVAL '1 millisecond')
            )
          )
        ORDER BY scheduled_at ASC
        LIMIT ${take}
        FOR UPDATE SKIP LOCKED
      `;

      if (!locked.length) return [];

      const ids = locked.map((r) => r.id);
      const claimed = [];

      for (const id of ids) {
        // Read current status under the row lock before incrementing.
        const current = await tx.emailOutbox.findUnique({ where: { id } });
        if (!current) continue;

        const fromStaleProcessing = current.status === "processing";
        const updated = await tx.emailOutbox.update({
          where: { id },
          data: {
            status: "processing",
            attemptCount: { increment: 1 },
            lastError: fromStaleProcessing
              ? "Recovered from interrupted send (stale processing)"
              : current.lastError,
            // Explicit touch so stale detection uses claim time (UTC via timestamptz).
            updatedAt: new Date(),
          },
        });
        claimed.push(updated);
      }

      return claimed;
    },
    {
      // ReadCommitted + SKIP LOCKED is the standard pattern for job queues.
      isolationLevel: "ReadCommitted",
      maxWait: 5000,
      timeout: 15000,
    }
  );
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
      outboxId: row.id,
    },
  });

  return updated;
};

const markFailed = async (row, errorMessage, actorUserId = null) => {
  const attempts = row.attemptCount;
  const exhausted = attempts >= row.maxAttempts;
  const nextSchedule = exhausted
    ? row.scheduledAt
    : new Date(Date.now() + backoffMs(attempts));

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
      outboxId: row.id,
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

/** Build provider headers for correlation (not an exactly-once guarantee). */
const { buildSendHeaders } = require("./emailRowProcessor");

module.exports = {
  enqueueEmail,
  claimDueEmails,
  markSent,
  markFailed,
  cancelEmail,
  backoffMs,
  isClaimCandidate,
  buildSendHeaders,
};
