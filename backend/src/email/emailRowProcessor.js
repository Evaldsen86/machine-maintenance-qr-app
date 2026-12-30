const { shouldSendAfterClaim } = require("./emailAttemptPolicy");

/** Build provider headers for correlation (not an exactly-once guarantee). */
const buildSendHeaders = (row) => ({
  "X-Maskiina-Outbox-Id": row.id,
  "X-Maskiina-Notification-Type": row.notificationType,
  "X-Maskiina-Idempotency-Key": row.idempotencyKey,
  ...(row.entityType && row.entityId
    ? { "X-Maskiina-Entity-Ref": `${row.entityType}:${row.entityId}` }
    : {}),
});

/**
 * Process one already-claimed outbox row (attemptCount already incremented).
 * Pure of Prisma — hooks must supply markSent / markFailed.
 */
const processClaimedOutboxRow = async (row, mailer, hooks) => {
  if (!hooks?.markSent || !hooks?.markFailed) {
    throw new Error("processClaimedOutboxRow requires markSent and markFailed hooks");
  }
  const buildHeaders = hooks.buildSendHeaders || buildSendHeaders;

  if (!shouldSendAfterClaim(row.attemptCount, row.maxAttempts)) {
    await hooks.markFailed(
      row,
      "Max attempts exceeded after interrupted send (no further provider call)"
    );
    return { sent: false, failed: true, providerCalled: false };
  }

  try {
    const headers = buildHeaders(row);
    const result = await mailer.send({
      to: row.recipientEmail,
      subject: row.subject,
      text: row.bodyText,
      html: row.bodyHtml || undefined,
      headers,
    });
    await hooks.markSent(row, result.messageId);
    return { sent: true, failed: false, providerCalled: true, messageId: result.messageId };
  } catch (err) {
    await hooks.markFailed(row, err.message || String(err));
    return { sent: false, failed: true, providerCalled: true };
  }
};

module.exports = {
  processClaimedOutboxRow,
  buildSendHeaders,
};
