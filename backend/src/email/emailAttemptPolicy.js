/**
 * Attempt-count policy for the email outbox.
 *
 * Semantics (critical):
 * - `attemptCount` is incremented when a row is *claimed*, before any provider send.
 * - A successful claim with resulting attemptCount = N means "this is send attempt N".
 * - Therefore with maxAttempts = 3, provider.send may run at most for N = 1, 2, 3.
 * - If a crash leaves the row in `processing` after the Nth claim, stale reclaim
 *   increments to N+1. When N+1 > maxAttempts, we must NOT call the provider again.
 *
 * Examples (maxAttempts = 3):
 * | Before claim | After claim | Action                         |
 * |--------------|-------------|--------------------------------|
 * | 0 (pending)  | 1           | send (attempt 1)               |
 * | 1 (failed)   | 2           | send (attempt 2)               |
 * | 2 (failed)   | 3           | send (attempt 3)               |
 * | 3 (failed)   | —           | not claimable (failed filter)  |
 * | 3 (stale proc)| 4          | mark failed, no send           |
 *
 * Using `attemptCount >= maxAttempts` after claim would incorrectly skip the
 * final allowed send (e.g. claim 2→3 would not send).
 */
const shouldSendAfterClaim = (attemptCount, maxAttempts) =>
  Number(attemptCount) <= Number(maxAttempts);

const DEFAULT_PROCESSING_STALE_MS = 5 * 60 * 1000;
/** Floor to avoid tight reclaim/send loops if misconfigured. */
const MIN_PROCESSING_STALE_MS = 30 * 1000;
const MAX_PROCESSING_STALE_MS = 24 * 60 * 60 * 1000;

const DEFAULT_MAX_ATTEMPTS = 3;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 20;

/**
 * Parse EMAIL_PROCESSING_STALE_MS: invalid/negative → default; below min → clamp.
 */
const parseProcessingStaleMs = (raw, { warn = () => {} } = {}) => {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_PROCESSING_STALE_MS;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    warn(
      `[email] Invalid EMAIL_PROCESSING_STALE_MS="${raw}", using default ${DEFAULT_PROCESSING_STALE_MS}ms`
    );
    return DEFAULT_PROCESSING_STALE_MS;
  }
  const floored = Math.floor(n);
  if (floored < MIN_PROCESSING_STALE_MS) {
    warn(
      `[email] EMAIL_PROCESSING_STALE_MS=${floored} is below minimum ${MIN_PROCESSING_STALE_MS}ms; clamping`
    );
    return MIN_PROCESSING_STALE_MS;
  }
  if (floored > MAX_PROCESSING_STALE_MS) {
    warn(
      `[email] EMAIL_PROCESSING_STALE_MS=${floored} exceeds maximum ${MAX_PROCESSING_STALE_MS}ms; clamping`
    );
    return MAX_PROCESSING_STALE_MS;
  }
  return floored;
};

const parseMaxAttempts = (raw, { warn = () => {} } = {}) => {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_MAX_ATTEMPTS;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < MIN_MAX_ATTEMPTS) {
    warn(`[email] Invalid EMAIL_MAX_ATTEMPTS="${raw}", using default ${DEFAULT_MAX_ATTEMPTS}`);
    return DEFAULT_MAX_ATTEMPTS;
  }
  const floored = Math.floor(n);
  if (floored > MAX_MAX_ATTEMPTS) {
    warn(`[email] EMAIL_MAX_ATTEMPTS=${floored} exceeds maximum ${MAX_MAX_ATTEMPTS}; clamping`);
    return MAX_MAX_ATTEMPTS;
  }
  return floored;
};

module.exports = {
  shouldSendAfterClaim,
  parseProcessingStaleMs,
  parseMaxAttempts,
  DEFAULT_PROCESSING_STALE_MS,
  MIN_PROCESSING_STALE_MS,
  MAX_PROCESSING_STALE_MS,
  DEFAULT_MAX_ATTEMPTS,
  MIN_MAX_ATTEMPTS,
  MAX_MAX_ATTEMPTS,
};
