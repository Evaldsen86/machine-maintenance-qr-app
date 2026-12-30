const env = require("../config/env");
const { createEmailProvider } = require("./providers");
const outboxService = require("./emailOutboxService");
const { processClaimedOutboxRow } = require("./emailRowProcessor");

let provider = null;
let processing = false;

const getProvider = () => {
  if (!provider) provider = createEmailProvider(env);
  return provider;
};

const setEmailProviderForTests = (p) => {
  provider = p;
};

/**
 * Process due outbox messages.
 * Concurrent safety across processes comes from claimDueEmails (SKIP LOCKED).
 *
 * @param {number} [limit]
 * @param {object} [deps] test injection
 */
const processEmailOutbox = async (limit = 20, deps = {}) => {
  const usingInjectedClaim = Boolean(deps.claimDueEmails);
  if (!usingInjectedClaim && processing) {
    return { processed: 0, sent: 0, failed: 0, skipped: true };
  }
  if (!usingInjectedClaim) processing = true;
  let sent = 0;
  let failed = 0;

  try {
    const claim = deps.claimDueEmails || outboxService.claimDueEmails;
    const rows = await claim(limit);
    const mailer = deps.provider || getProvider();
    const hooks = {
      markSent: deps.markSent || outboxService.markSent,
      markFailed: deps.markFailed || outboxService.markFailed,
      buildSendHeaders: deps.buildSendHeaders || outboxService.buildSendHeaders,
    };

    for (const row of rows) {
      const result = await processClaimedOutboxRow(row, mailer, hooks);
      if (result.sent) sent += 1;
      if (result.failed) failed += 1;
    }

    return { processed: rows.length, sent, failed };
  } finally {
    if (!usingInjectedClaim) processing = false;
  }
};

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
  processClaimedOutboxRow,
  setEmailProviderForTests,
  getProvider,
};
