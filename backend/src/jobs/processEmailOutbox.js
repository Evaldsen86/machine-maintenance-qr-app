const { processEmailOutbox } = require("../email/emailDispatcher");

/**
 * CLI: node src/jobs/processEmailOutbox.js
 * Processes pending/failed email outbox rows.
 */
const main = async () => {
  const limit = Number(process.argv[2] || 50);
  const result = await processEmailOutbox(limit);
  console.log("[email-job]", result);
  process.exit(0);
};

main().catch((err) => {
  console.error("[email-job] failed", err);
  process.exit(1);
});
