const path = require("path");
const dotenv = require("dotenv");
const { assertProductionSecrets } = require("./security");

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const required = ["DATABASE_URL", "JWT_SECRET"];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

assertProductionSecrets(process.env);

const parseOrigins = (value) =>
  (value || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);

const parseBool = (value, defaultValue = false) => {
  if (value === undefined || value === null || value === "") return defaultValue;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
};

const emailProvider = (process.env.EMAIL_PROVIDER || "console").toLowerCase();
const emailEnabled = parseBool(process.env.EMAIL_ENABLED, false);

if (emailEnabled && emailProvider === "smtp") {
  for (const key of ["SMTP_HOST", "EMAIL_FROM"]) {
    if (!process.env[key]) {
      throw new Error(`Missing required environment variable for SMTP email: ${key}`);
    }
  }
}

module.exports = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || process.env.BACKEND_PORT || 3000),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "15m",
  refreshExpiresIn: process.env.REFRESH_EXPIRES_IN || "14d",
  refreshCookieName: process.env.REFRESH_COOKIE_NAME || "maskiina_refresh",
  cookieSecure: parseBool(process.env.COOKIE_SECURE, (process.env.NODE_ENV || "development") === "production"),
  corsOrigins: parseOrigins(process.env.CORS_ORIGIN),
  appPublicUrl: (process.env.APP_PUBLIC_URL || "http://localhost:8081").replace(/\/+$/, ""),
  // Number of reverse proxies in front of the API (e.g. 1 behind nginx).
  trustProxy: Number(process.env.TRUST_PROXY || 0),
  publicQrRateLimit: Number(process.env.PUBLIC_QR_RATE_LIMIT || 120),
  loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT || 10),
  authRateLimit: Number(process.env.AUTH_RATE_LIMIT || 300),
  refreshReuseGraceMs: Number(process.env.REFRESH_REUSE_GRACE_MS || 15000),
  email: {
    enabled: emailEnabled,
    provider: emailProvider,
    from: process.env.EMAIL_FROM || "Maskiina <noreply@localhost>",
    replyTo: process.env.EMAIL_REPLY_TO || "",
    maxAttempts: Number(process.env.EMAIL_MAX_ATTEMPTS || 3),
    processOnEnqueue: parseBool(process.env.EMAIL_PROCESS_ON_ENQUEUE, true),
    jobSecret: process.env.EMAIL_JOB_SECRET || "",
    smtp: {
      host: process.env.SMTP_HOST || "",
      port: Number(process.env.SMTP_PORT || 587),
      secure: parseBool(process.env.SMTP_SECURE, false),
      user: process.env.SMTP_USER || "",
      pass: process.env.SMTP_PASS || "",
    },
  },
};
