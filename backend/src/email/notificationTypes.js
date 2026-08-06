/**
 * Known notification type keys.
 * Adding a type here does not require a database migration —
 * only a template, enqueue hook, and optional Settings UI row.
 */
const NOTIFICATION_TYPES = {
  TIME_ENTRY_SUBMITTED: "time_entry_submitted",
};

const DEFAULT_RECIPIENT_CONFIG = {
  userIds: [],
  roleCodes: ["leader", "admin"],
  externalEmails: [],
};

const normalizeRecipientConfig = (raw) => {
  const cfg = raw && typeof raw === "object" ? raw : {};
  return {
    userIds: Array.isArray(cfg.userIds) ? cfg.userIds.filter((id) => typeof id === "string") : [],
    roleCodes: Array.isArray(cfg.roleCodes)
      ? cfg.roleCodes.filter((c) => typeof c === "string").map((c) => c.toLowerCase())
      : [],
    externalEmails: Array.isArray(cfg.externalEmails)
      ? cfg.externalEmails
          .filter((e) => typeof e === "string")
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean)
      : [],
  };
};

module.exports = {
  NOTIFICATION_TYPES,
  DEFAULT_RECIPIENT_CONFIG,
  normalizeRecipientConfig,
};
