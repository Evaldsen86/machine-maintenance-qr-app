// Pure checks so they can be unit tested without a database.
const PLACEHOLDER = /change[-_ ]?me|replace[-_ ]?me|your[-_ ]?secret|example|placeholder/i;

const isWeakSecret = (value) =>
  typeof value !== "string" || value.length < 32 || PLACEHOLDER.test(value) || new Set(value).size < 10;

const assertProductionSecrets = (env) => {
  if (env.NODE_ENV !== "production") return;
  if (isWeakSecret(env.JWT_SECRET)) {
    throw new Error("JWT_SECRET must be a random value of at least 32 characters in production");
  }
  if (env.EMAIL_JOB_SECRET && isWeakSecret(env.EMAIL_JOB_SECRET)) {
    throw new Error("EMAIL_JOB_SECRET must be a random value of at least 32 characters in production");
  }
  if (!env.APP_PUBLIC_URL || !/^https:\/\//.test(env.APP_PUBLIC_URL)) {
    throw new Error("APP_PUBLIC_URL must be set to an https:// URL in production");
  }
};

const requireSeedPassword = (env, key) => {
  const value = env[key] || env.SEED_PASSWORD || "";
  if (value.length < 12 || value.length > 128 || PLACEHOLDER.test(value)) {
    throw new Error(`${key} (or SEED_PASSWORD) must be set to a non-default password of at least 12 characters`);
  }
  return value;
};

// Keeps public QR tokens in API paths and /q/ page URLs out of access logs.
const redactQrTokens = (value) =>
  typeof value === "string" ? value.replace(/(\/(?:public\/qr|q)\/)[^/?#]+/gi, "$1[redacted]") : value;

module.exports = { redactQrTokens, isWeakSecret, assertProductionSecrets, requireSeedPassword };
