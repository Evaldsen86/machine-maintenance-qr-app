const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { sanitizeDetails } = require("./auditLogService");

const serialize = (row) => ({
  id: row.id,
  companyId: row.companyId,
  actorUserId: row.actorUserId,
  actorName: row.actorUser?.fullName || null,
  actorEmail: row.actorUser?.email || null,
  action: row.action,
  entityType: row.entityType,
  entityId: row.entityId,
  targetUserId: row.targetUserId,
  machineId: row.machineId,
  taskId: row.taskId,
  details: sanitizeDetails(row.details) || null,
  ipAddress: row.ipAddress,
  createdAt: row.createdAt,
});

const listAuditLogs = async (auth, query = {}) => {
  const where = { companyId: auth.companyId };
  if (query.action) where.action = query.action;
  if (query.entityType) where.entityType = query.entityType;
  if (query.entityId) where.entityId = query.entityId;
  if (query.actorUserId) where.actorUserId = query.actorUserId;
  if (query.from || query.to) {
    where.createdAt = {};
    if (query.from) {
      const from = new Date(query.from);
      if (Number.isNaN(from.getTime())) throw new ApiError(400, "Invalid from");
      where.createdAt.gte = from;
    }
    if (query.to) {
      const to = new Date(query.to);
      if (Number.isNaN(to.getTime())) throw new ApiError(400, "Invalid to");
      where.createdAt.lte = to;
    }
  }
  const take = query.limit || 50;
  const skip = query.offset || 0;
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
      skip,
      include: { actorUser: { select: { fullName: true, email: true } } },
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { items: rows.map(serialize), total, limit: take, offset: skip };
};

module.exports = { listAuditLogs };
