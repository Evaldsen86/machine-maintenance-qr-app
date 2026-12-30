const env = require("../config/env");
const { createEmailProvider } = require("./providers");
const { claimDueEmails, markSent, markFailed, renewEmailLease, cancelClaimedEmail, emailLeaseMs } = require("./emailOutboxService");

let provider = null;
let processing = false;

const getProvider = () => {
  if (!provider) provider = createEmailProvider(env);
  return provider;
};

/** Test helper — inject mock provider */
const setEmailProviderForTests = (p) => {
  provider = p;
};

const isPermanent = (err) => Number(err?.responseCode) >= 500 && Number(err?.responseCode) < 600;

const dispatch = async (limit, companyId, now) => {
  let sent = 0;
  let failed = 0;
  let cancelled = 0;
  const rows = await claimDueEmails(limit, { companyId, now });
  const mailer = getProvider();

  for (const claimed of rows) {
    // Live clock: a slow batch must extend each lease from the moment the row is handled.
    if (!(await renewEmailLease(claimed, new Date()))) continue;
    const beat = setInterval(() => renewEmailLease(claimed, new Date()).catch(() => false), Math.max(50, Math.floor(emailLeaseMs() / 3)));
    try {
    let row = claimed;
    if (row.source === "automation") {
      // Lazy require: the guard depends on the outbox service.
      const { prepareForDispatch } = require("../automation/lifecycle");
      const prepared = await prepareForDispatch(row);
      if (prepared.cancel) {
        await cancelClaimedEmail(row, prepared.cancel);
        cancelled += 1;
        continue;
      }
      row = prepared.row;
    }

    let result;
    try {
      result = await mailer.send({
        to: row.recipientEmail,
        subject: row.subject,
        text: row.bodyText,
        html: row.bodyHtml || undefined,
        messageId: `<${row.id}@outbox.maskiina>`,
      });
    } catch (err) {
      await markFailed(row, err.message || String(err), null, { permanent: isPermanent(err), now });
      failed += 1;
      continue;
    }
    // Outside the catch: a database error here must not be treated as a send failure.
    if (await markSent(row, result.messageId, null, { transport: mailer.name || null, isSimulated: Boolean(result.previewOnly) })) sent += 1;
    } finally {
      clearInterval(beat);
    }
  }

  return { processed: rows.length, sent, failed, cancelled };
};

/**
 * Process due outbox messages. Safe to call concurrently (claims use row locks).
 * With `companyId` only that company's rows are processed.
 */
const processEmailOutbox = async (limit = 20, { companyId, now } = {}) => {
  if (companyId) return dispatch(limit, companyId, now);
  if (processing) return { processed: 0, sent: 0, failed: 0, skipped: true };
  processing = true;
  try {
    return await dispatch(limit);
  } finally {
    processing = false;
  }
};

/**
 * Fire-and-forget after enqueue. Never throws to callers.
 */
const processEmailOutboxAsync = () => {
  if (!env.email.processOnEnqueue) return;
  setImmediate(() => {
    processEmailOutbox().catch((err) => {
      console.error("[email] outbox processing error", err.message || err);
    });
  });
};

module.exports = {
  processEmailOutbox,
  processEmailOutboxAsync,
  setEmailProviderForTests,
  getProvider,
};
