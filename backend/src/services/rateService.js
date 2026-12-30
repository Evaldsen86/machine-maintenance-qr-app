const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { capabilitiesFor } = require("../utils/accessControl");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const auditCtx = (req) => ({
  ipAddress: req?.ip,
  userAgent: req?.get?.("user-agent"),
});

const moneyNumber = (value) => (value == null ? null : Number(value));

const canManageRates = (auth) => Boolean(capabilitiesFor(auth).manageRates);
const canReadCostRates = (auth) => Boolean(capabilitiesFor(auth).readCostRates);
const canReadSalesRates = (auth) => Boolean(capabilitiesFor(auth).readSalesRates);

const requireManageRates = (auth) => {
  if (!canManageRates(auth)) throw new ApiError(403, "Insufficient permission");
};

const requireReadRates = (auth) => {
  if (!canReadCostRates(auth) && !canReadSalesRates(auth)) {
    throw new ApiError(403, "Insufficient permission");
  }
};

const RATE_INCLUDE = {
  user: { select: { id: true, fullName: true } },
  customer: { select: { id: true, name: true } },
  workOrder: { select: { id: true, number: true, title: true } },
};

const serializeRate = (row) => ({
  id: row.id,
  kind: row.kind,
  userId: row.userId,
  userName: row.user?.fullName || null,
  customerId: row.customerId,
  customerName: row.customer?.name || null,
  workOrderId: row.workOrderId,
  workOrderNumber: row.workOrder?.number || null,
  workOrderTitle: row.workOrder?.title || null,
  hourlyRate: moneyNumber(row.hourlyRate),
  currency: row.currency,
  validFrom: row.validFrom,
  validTo: row.validTo,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const parseDate = (value, field) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError(400, `Invalid ${field}`);
  return date;
};

const subjectWhere = ({ kind, userId, customerId, workOrderId }) => {
  if (kind === "cost") return { kind, userId, customerId: null, workOrderId: null };
  if (workOrderId) return { kind, userId: null, customerId: null, workOrderId };
  return { kind, userId: null, customerId, workOrderId: null };
};

const rangesOverlap = (aFrom, aTo, bFrom, bTo) => {
  const aEnd = aTo ? aTo.getTime() : Number.POSITIVE_INFINITY;
  const bEnd = bTo ? bTo.getTime() : Number.POSITIVE_INFINITY;
  return aFrom.getTime() < bEnd && bFrom.getTime() < aEnd;
};

const assertSubjectInTenant = async (companyId, body) => {
  if (body.kind === "cost") {
    const user = await prisma.user.findFirst({
      where: tenantWhere(companyId, { id: body.userId }),
      select: { id: true },
    });
    if (!user) throw new ApiError(404, "User not found");
    return;
  }
  if (body.customerId) {
    const customer = await prisma.customer.findFirst({
      where: tenantWhere(companyId, { id: body.customerId }),
      select: { id: true },
    });
    if (!customer) throw new ApiError(404, "Customer not found");
  }
  if (body.workOrderId) {
    const workOrder = await prisma.workOrder.findFirst({
      where: tenantWhere(companyId, { id: body.workOrderId }),
      select: { id: true },
    });
    if (!workOrder) throw new ApiError(404, "Work order not found");
  }
};

const findApplicableRate = async (tx, { companyId, kind, userId, customerId, workOrderId, at }) => {
  const when = at instanceof Date ? at : new Date(at);
  return tx.rateCard.findFirst({
    where: {
      companyId,
      deletedAt: null,
      ...subjectWhere({ kind, userId, customerId, workOrderId }),
      validFrom: { lte: when },
      OR: [{ validTo: null }, { validTo: { gt: when } }],
    },
    orderBy: { validFrom: "desc" },
  });
};

const resolveEntryBillingContext = async (tx, entry) => {
  let workOrderId = entry.workOrderId || null;
  let customerId = entry.customerId || null;

  if (entry.taskId) {
    const task = await tx.task.findFirst({
      where: { companyId: entry.companyId, id: entry.taskId, deletedAt: null },
      select: { workOrderId: true, workOrder: { select: { customerId: true } } },
    });
    if (task?.workOrderId) {
      workOrderId = task.workOrderId;
      customerId = task.workOrder?.customerId || customerId;
    } else {
      workOrderId = workOrderId || task?.workOrderId || null;
      customerId = customerId || task?.workOrder?.customerId || null;
    }
  }

  if (workOrderId && !customerId) {
    const workOrder = await tx.workOrder.findFirst({
      where: { companyId: entry.companyId, id: workOrderId, deletedAt: null },
      select: { customerId: true },
    });
    customerId = workOrder?.customerId || null;
  }

  return { workOrderId, customerId };
};

const snapshotRatesForApproval = async (tx, entry) => {
  const at = entry.startTime;
  const cost = await findApplicableRate(tx, {
    companyId: entry.companyId,
    kind: "cost",
    userId: entry.userId,
    at,
  });
  if (!cost) {
    throw new ApiError(409, "Required employee cost rate is missing");
  }

  const { workOrderId, customerId } = await resolveEntryBillingContext(tx, entry);
  const billable = Number(entry.billableMinutes || 0) > 0;
  let sales = null;

  if (billable && (workOrderId || customerId)) {
    if (workOrderId) {
      sales = await findApplicableRate(tx, {
        companyId: entry.companyId,
        kind: "sale",
        workOrderId,
        at,
      });
    }
    if (!sales && customerId) {
      sales = await findApplicableRate(tx, {
        companyId: entry.companyId,
        kind: "sale",
        customerId,
        at,
      });
    }
    if (!sales) {
      throw new ApiError(
        409,
        workOrderId ? "Required work-order sales rate is missing" : "Required customer sales rate is missing"
      );
    }
  }

  return {
    hourlyRateInternal: cost.hourlyRate,
    hourlyRateCustomer: sales ? sales.hourlyRate : null,
    workOrderId,
    customerId,
  };
};

const listRates = async (auth, query = {}) => {
  requireReadRates(auth);

  const kindFilter = query.kind;
  if (kindFilter === "cost" && !canReadCostRates(auth)) {
    throw new ApiError(403, "Insufficient permission");
  }
  if (kindFilter === "sale" && !canReadSalesRates(auth)) {
    throw new ApiError(403, "Insufficient permission");
  }

  const kinds = [];
  if (canReadCostRates(auth) && kindFilter !== "sale") kinds.push("cost");
  if (canReadSalesRates(auth) && kindFilter !== "cost") kinds.push("sale");
  if (!kinds.length) throw new ApiError(403, "Insufficient permission");

  const rows = await prisma.rateCard.findMany({
    where: tenantWhere(auth.companyId, {
      kind: { in: kinds },
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.workOrderId ? { workOrderId: query.workOrderId } : {}),
    }),
    include: RATE_INCLUDE,
    orderBy: [{ kind: "asc" }, { validFrom: "desc" }],
  });

  return rows
    .filter((row) => (row.kind === "cost" ? canReadCostRates(auth) : canReadSalesRates(auth)))
    .map(serializeRate);
};

const getRate = async (auth, id) => {
  requireReadRates(auth);
  const row = await prisma.rateCard.findFirst({
    where: tenantWhere(auth.companyId, { id }),
    include: RATE_INCLUDE,
  });
  if (!row) throw new ApiError(404, "Rate not found");
  if (row.kind === "cost" && !canReadCostRates(auth)) throw new ApiError(403, "Insufficient permission");
  if (row.kind === "sale" && !canReadSalesRates(auth)) throw new ApiError(403, "Insufficient permission");
  return serializeRate(row);
};

const createRate = async (auth, body, req) => {
  requireManageRates(auth);
  await assertSubjectInTenant(auth.companyId, body);

  const validFrom = parseDate(body.validFrom, "validFrom");
  const validTo = body.validTo ? parseDate(body.validTo, "validTo") : null;
  if (validTo && validTo.getTime() <= validFrom.getTime()) {
    throw new ApiError(400, "validTo must be after validFrom");
  }

  const subject = subjectWhere(body);
  const lockKey = [
    auth.companyId,
    body.kind,
    body.userId || "",
    body.customerId || "",
    body.workOrderId || "",
  ].join(":");
  const created = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    const existing = await tx.rateCard.findMany({
      where: tenantWhere(auth.companyId, subject),
      orderBy: { validFrom: "asc" },
    });

    for (const row of existing) {
      if (row.validFrom.getTime() === validFrom.getTime()) {
        throw new ApiError(409, "A rate already exists for that start date");
      }
    }

    const next = existing.find((row) => row.validFrom.getTime() > validFrom.getTime());
    const resolvedValidTo = validTo || (next ? next.validFrom : null);

    for (const row of existing) {
      if (!rangesOverlap(validFrom, resolvedValidTo, row.validFrom, row.validTo)) continue;
      if (row.validFrom.getTime() < validFrom.getTime() && (!row.validTo || row.validTo.getTime() > validFrom.getTime())) {
        await tx.rateCard.update({
          where: { id: row.id },
          data: { validTo: validFrom },
        });
        continue;
      }
      throw new ApiError(409, "Rate dates overlap an existing rate");
    }

    const row = await tx.rateCard.create({
      data: {
        companyId: auth.companyId,
        kind: body.kind,
        userId: body.kind === "cost" ? body.userId : null,
        customerId: body.kind === "sale" ? body.customerId || null : null,
        workOrderId: body.kind === "sale" ? body.workOrderId || null : null,
        hourlyRate: body.hourlyRate,
        currency: (body.currency || "DKK").toUpperCase(),
        validFrom,
        validTo: resolvedValidTo,
      },
      include: RATE_INCLUDE,
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "rate_card",
      entityId: row.id,
      targetUserId: row.userId,
      details: {
        kind: row.kind,
        userId: row.userId,
        customerId: row.customerId,
        workOrderId: row.workOrderId,
        validFrom: row.validFrom.toISOString(),
        validTo: row.validTo ? row.validTo.toISOString() : null,
      },
      ...auditCtx(req),
    });

    return row;
  });

  return serializeRate(created);
};

const deleteRate = async (auth, id, req) => {
  requireManageRates(auth);
  const existing = await prisma.rateCard.findFirst({
    where: tenantWhere(auth.companyId, { id }),
  });
  if (!existing) throw new ApiError(404, "Rate not found");

  await prisma.$transaction(async (tx) => {
    await tx.rateCard.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "delete",
      entityType: "rate_card",
      entityId: id,
      targetUserId: existing.userId,
      details: { kind: existing.kind },
      ...auditCtx(req),
    });
  });
};

module.exports = {
  listRates,
  getRate,
  createRate,
  deleteRate,
  snapshotRatesForApproval,
  findApplicableRate,
  canReadCostRates,
};
