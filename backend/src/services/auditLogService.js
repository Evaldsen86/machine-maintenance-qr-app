const { prisma } = require("../lib/prisma");

const SECRET_KEY = /pass(word|wd)?|hash|token|secret|cookie|jwt|authorization|refresh|qr[_-]?token|public[_-]?token/i;

const sanitizeValue = (value, depth = 0) => {
  if (value == null) return value;
  if (depth > 6) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [key, nested] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? "[redacted]" : sanitizeValue(nested, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
};

const sanitizeDetails = (details) => {
  if (details == null) return undefined;
  if (typeof details !== "object" || Array.isArray(details)) return { value: sanitizeValue(details) };
  return sanitizeValue(details);
};

const auditMeta = (req) => ({
  ipAddress: req?.ip || null,
  userAgent:
    typeof req?.headers?.["user-agent"] === "string"
      ? req.headers["user-agent"].slice(0, 300)
      : typeof req?.get?.("user-agent") === "string"
        ? req.get("user-agent").slice(0, 300)
        : null,
});

/**
 * @param {object} params
 * @param {import('@prisma/client').Prisma.TransactionClient} [params.tx]
 */
const recordAuditLog = async ({
  tx,
  companyId,
  actorUserId,
  action,
  entityType,
  entityId,
  targetUserId,
  machineId,
  taskId,
  details,
  ipAddress,
  userAgent,
}) => {
  const client = tx || prisma;
  return client.auditLog.create({
    data: {
      companyId,
      actorUserId: actorUserId || null,
      action,
      entityType,
      entityId: entityId || null,
      targetUserId: targetUserId || null,
      machineId: machineId || null,
      taskId: taskId || null,
      details: sanitizeDetails(details),
      ipAddress: ipAddress || null,
      userAgent: userAgent || null,
    },
  });
};

const recordAuditFromReq = (req, params) =>
  recordAuditLog({
    ...auditMeta(req),
    ...params,
  });

module.exports = { recordAuditLog, recordAuditFromReq, sanitizeDetails, auditMeta };
