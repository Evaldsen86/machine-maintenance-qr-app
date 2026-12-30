const crypto = require("crypto");
const { Prisma } = require("@prisma/client");
const { prisma } = require("../lib/prisma");
const { ts } = require("../lib/sqlTime");
const { recordAuditLog } = require("../services/auditLogService");
const env = require("../config/env");

// Read at call time so tests can shorten the lease.
const emailLeaseMs = () => {
  const v = Number(process.env.EMAIL_LEASE_MS);
  return Number.isFinite(v) && v >= 100 ? v : 5 * 60 * 1000;
};

const backoffMs = (attemptCount) => {
  if (attemptCount <= 1) return 60 * 1000;
  if (attemptCount === 2) return 5 * 60 * 1000;
  return 30 * 60 * 1000;
};

/**
 * Insert an outbox row; skip duplicates via unique idempotency_key.
 * Pass `tx` to join the caller's transaction.
 * @returns {Promise<object|null>} created row, or null for a duplicate
 */
const enqueueEmail = async ({
  tx,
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
  source = "system",
  scheduledAt,
}) => {
  const insert = async (client) => {
    const [row] = await client.emailOutbox.createManyAndReturn({
      skipDuplicates: true,
      data: [
        {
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
          source,
          scheduledAt: scheduledAt || new Date(),
          maxAttempts: env.email.maxAttempts,
          idempotencyKey,
        },
      ],
    });
    if (!row) return null;

    await recordAuditLog({
      tx: client,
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
  };
  return tx ? insert(tx) : prisma.$transaction(insert);
};

const companyFilter = (companyId) => (companyId ? Prisma.sql`AND company_id = ${companyId}::uuid` : Prisma.empty);

// Exhausted failures are excluded in SQL so they cannot crowd out new mail.
const dueFilter = (now) => Prisma.sql`
  scheduled_at <= ${ts(now)}
  AND (status = 'pending' OR (status = 'failed' AND attempt_count < max_attempts))`;

const expiredFilter = (now) => Prisma.sql`
  status = 'processing'
  AND (locked_until < ${ts(now)} OR (locked_until IS NULL AND updated_at < ${ts(new Date(now.getTime() - emailLeaseMs()))}))`;

/** Keep linked automation deliveries in step with their outbox row. */
const syncDeliveries = (tx, row, status, extra = {}) =>
  row.source === "automation"
    ? tx.automationDelivery.updateMany({
        where: { companyId: row.companyId, emailOutboxId: row.id, status: { not: "cancelled" } },
        data: { status, attemptCount: row.attemptCount, ...extra },
      })
    : null;

const recordFailure = async (tx, row, errorMessage, { actorUserId = null, permanent = false, now = new Date() } = {}) => {
  const attempts = row.attemptCount;
  const exhausted = permanent || attempts >= row.maxAttempts;
  const lastError = String(errorMessage || "Unknown error").slice(0, 2000);
  const updated = await tx.emailOutbox.update({
    where: { id: row.id },
    data: {
      status: "failed",
      lastError,
      scheduledAt: exhausted ? row.scheduledAt : new Date(now.getTime() + backoffMs(attempts)),
      ...(exhausted && attempts < row.maxAttempts ? { maxAttempts: attempts } : {}),
      lockedBy: null,
      lockedUntil: null,
    },
  });
  await syncDeliveries(tx, updated, exhausted ? "failed" : "queued", { lastError });
  await recordAuditLog({
    tx,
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
      lastError,
    },
  });
  return updated;
};

/** Recover rows left in `processing` by a crashed dispatcher. */
const recoverStuckEmails = async ({ companyId, now = new Date() } = {}) =>
  prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`SELECT id FROM email_outbox WHERE ${expiredFilter(now)} ${companyFilter(companyId)} LIMIT 100 FOR UPDATE SKIP LOCKED`;
    for (const { id } of rows) {
      const row = await tx.emailOutbox.findUnique({ where: { id } });
      if (row.recipientUserId) {
        await recordFailure(tx, row, "Lease expired during sending", { now });
      } else {
        // The outcome is unknown; do not risk a second copy to an external address.
        await recordFailure(tx, row, "Outcome unknown: lease expired during sending", { now, permanent: true });
      }
    }
    return rows.length;
  });

const companiesWithDueEmails = async (now = new Date()) => {
  const rows = await prisma.$queryRaw`
    SELECT DISTINCT company_id AS id FROM email_outbox
    WHERE ((${dueFilter(now)}) OR (${expiredFilter(now)}))
      AND company_id IN (SELECT id FROM companies WHERE status = 'active' AND deleted_at IS NULL)`;
  return rows.map((r) => r.id);
};

/**
 * Claim due outbox rows for processing (pending, or failed with retries left).
 */
const claimDueEmails = async (limit = 20, { companyId, now = new Date() } = {}) => {
  await recoverStuckEmails({ companyId, now });
  const take = Math.max(1, Math.min(Math.floor(Number(limit)) || 20, 200));
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`
      SELECT id FROM email_outbox WHERE ${dueFilter(now)} ${companyFilter(companyId)}
      ORDER BY scheduled_at LIMIT ${take} FOR UPDATE SKIP LOCKED`;
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    await tx.emailOutbox.updateMany({
      where: { id: { in: ids } },
      data: {
        status: "processing",
        attemptCount: { increment: 1 },
        lockedBy: crypto.randomUUID(),
        lockedUntil: new Date(now.getTime() + emailLeaseMs()),
      },
    });
    const claimed = await tx.emailOutbox.findMany({ where: { id: { in: ids } }, orderBy: { scheduledAt: "asc" } });
    for (const row of claimed) {
      await recordAuditLog({
        tx,
        companyId: row.companyId,
        action: "status_change",
        entityType: "email_outbox",
        entityId: row.id,
        details: { status: "processing", attemptCount: row.attemptCount },
      });
    }
    return claimed;
  });
};

/** Run `fn` only while this claim still owns the row. */
const whileClaimed = (row, fn) =>
  prisma.$transaction(async (tx) => {
    const owned = await tx.$queryRaw`SELECT id FROM email_outbox WHERE id = ${row.id}::uuid AND status = 'processing' AND locked_by = ${row.lockedBy} FOR UPDATE`;
    return owned.length ? fn(tx) : null;
  });

const renewEmailLease = async (row, now = new Date()) =>
  (await prisma.emailOutbox.updateMany({
    where: { id: row.id, status: "processing", lockedBy: row.lockedBy },
    data: { lockedUntil: new Date(now.getTime() + emailLeaseMs()) },
  })).count === 1;

const markSent = async (row, messageId, actorUserId = null, { transport = null, isSimulated = false } = {}) =>
  whileClaimed(row, async (tx) => {
    const updated = await tx.emailOutbox.update({
      where: { id: row.id },
      data: { status: "sent", sentAt: new Date(), providerMessageId: messageId || null, lastError: null, lockedBy: null, lockedUntil: null, transport, isSimulated },
    });
    await syncDeliveries(tx, updated, "delivered", { lastError: null });
    await recordAuditLog({
      tx,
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
        isSimulated,
      },
    });
    return updated;
  });

const markFailed = async (row, errorMessage, actorUserId = null, opts = {}) =>
  whileClaimed(row, (tx) => recordFailure(tx, row, errorMessage, { actorUserId, ...opts }));

const cancelClaimedEmail = (row, reason) =>
  whileClaimed(row, async (tx) => {
    const updated = await tx.emailOutbox.update({
      where: { id: row.id },
      data: { status: "cancelled", cancelReason: reason, lockedBy: null, lockedUntil: null },
    });
    await syncDeliveries(tx, updated, "cancelled", { lastError: reason });
    await recordAuditLog({ tx, companyId: row.companyId, action: "status_change", entityType: "email_outbox", entityId: row.id, details: { status: "cancelled", reason } });
    return updated;
  });

const cancelEmail = async (id, companyId, reason, tx) => {
  const run = async (client) => {
    const pending = await client.emailOutbox.findFirst({
      where: { id, companyId, status: { in: ["pending", "failed"] } },
      select: { id: true },
    });
    const result = await client.emailOutbox.updateMany({
      where: { id, companyId, status: { in: ["pending", "failed"] } },
      data: { status: "cancelled", lastError: reason || "cancelled", cancelReason: reason || "cancelled" },
    });
    if (result.count && pending) {
      await recordAuditLog({
        tx: client,
        companyId,
        action: "status_change",
        entityType: "email_outbox",
        entityId: id,
        details: { status: "cancelled", reason: reason || "cancelled" },
      });
    }
    return result;
  };
  return tx ? run(tx) : prisma.$transaction(run);
};

module.exports = {
  enqueueEmail,
  claimDueEmails,
  recoverStuckEmails,
  companiesWithDueEmails,
  renewEmailLease,
  markSent,
  markFailed,
  cancelClaimedEmail,
  cancelEmail,
  backoffMs,
  emailLeaseMs,
};
