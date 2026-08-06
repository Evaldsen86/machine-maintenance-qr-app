const env = require("../config/env");
const { createEmailProvider } = require("./providers");
const { claimDueEmails, markSent, markFailed } = require("./emailOutboxService");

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

/**
 * Process due outbox messages. Safe to call concurrently (claim uses conditional update).
 * @returns {Promise<{ processed: number, sent: number, failed: number, skipped?: boolean }>}
 */
const processEmailOutbox = async (limit = 20) => {
  if (processing) return { processed: 0, sent: 0, failed: 0, skipped: true };
  processing = true;
  let sent = 0;
  let failed = 0;

  try {
    const rows = await claimDueEmails(limit);
    const mailer = getProvider();

    for (const row of rows) {
      try {
        const result = await mailer.send({
          to: row.recipientEmail,
          subject: row.subject,
          text: row.bodyText,
          html: row.bodyHtml || undefined,
        });
        await markSent(row, result.messageId);
        sent += 1;
      } catch (err) {
        await markFailed(row, err.message || String(err));
        failed += 1;
      }
    }

    return { processed: rows.length, sent, failed };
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
