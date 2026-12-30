const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { capabilitiesFor } = require("../utils/accessControl");
const { money, timeAmount } = require("../utils/invoiceCalc");
const {
  moneyNumber,
  approvedMinutesFromEntry,
  lineAmountFromSnapshot,
} = require("../utils/payrollCalc");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const auditCtx = (req) => ({
  ipAddress: req?.ip,
  userAgent: req?.get?.("user-agent"),
});

const isFinanceActor = (auth) => {
  const caps = capabilitiesFor(auth);
  return Boolean(caps.exportPayroll || caps.manageRates);
};

const canCreateAdjustment = (auth) => isFinanceActor(auth);
const canReadAdjustments = (auth) => {
  const caps = capabilitiesFor(auth);
  return Boolean(caps.exportPayroll || caps.readInvoices || caps.manageRates);
};

const requireCreate = (auth) => {
  if (!canCreateAdjustment(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireRead = (auth) => {
  if (!canReadAdjustments(auth)) throw new ApiError(403, "Insufficient permission");
};

const ADJUSTMENT_INCLUDE = {
  actor: { select: { id: true, fullName: true } },
  timeEntry: {
    select: {
      id: true,
      durationMinutes: true,
      billableMinutes: true,
      hourlyRateInternal: true,
      hourlyRateCustomer: true,
      payrollStatus: true,
      billingStatus: true,
      user: { select: { fullName: true } },
    },
  },
  payrollExport: { select: { id: true, status: true, totalMinutes: true, totalAmount: true, fileChecksum: true } },
  invoice: { select: { id: true, invoiceNumber: true, status: true, totalAmount: true } },
};

const serializeAdjustment = (row, auth) => {
  const caps = capabilitiesFor(auth);
  const result = {
    id: row.id,
    domain: row.domain,
    kind: row.kind,
    timeEntryId: row.timeEntryId,
    timeEntryUserName: row.timeEntry?.user?.fullName || null,
    payrollExportId: row.payrollExportId,
    payrollExportLineId: row.payrollExportLineId,
    invoiceId: row.invoiceId,
    invoiceNumber: row.invoice?.invoiceNumber || null,
    invoiceLineId: row.invoiceLineId,
    originalMinutes: row.originalMinutes,
    correctedMinutes: row.correctedMinutes,
    minutesDelta: row.minutesDelta,
    billingOriginalMinutes: row.billingOriginalMinutes,
    billingMinutesDelta: row.billingMinutesDelta,
    reason: row.reason,
    actorUserId: row.actorUserId,
    actorName: row.actor?.fullName || null,
    status: row.status,
    resultPayrollExportLineId: row.resultPayrollExportLineId,
    resultBillableItemId: row.resultBillableItemId,
    appliedAt: row.appliedAt,
    createdAt: row.createdAt,
    originalPayrollStatus: row.timeEntry?.payrollStatus || null,
    originalBillingStatus: row.timeEntry?.billingStatus || null,
  };
  if (caps.readCostRates) {
    result.originalHourlyRate = moneyNumber(row.originalHourlyRate);
    result.correctedHourlyRate = moneyNumber(row.correctedHourlyRate);
    result.amountDelta = moneyNumber(row.amountDelta);
  }
  if (caps.readSalesRates || caps.readInvoices) {
    result.billingAmountDelta = moneyNumber(row.billingAmountDelta);
  }
  return result;
};

const lockEntry = async (tx, companyId, id) => {
  await tx.$queryRaw`SELECT id FROM time_entries WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
};

const findExportedLine = async (tx, companyId, timeEntryId) =>
  tx.payrollExportLine.findFirst({
    where: {
      companyId,
      timeEntryId,
      kind: "original",
      releasedAt: null,
      payrollExport: { status: { in: ["finalized", "sent"] }, deletedAt: null },
    },
    include: { payrollExport: true },
    orderBy: { createdAt: "desc" },
  });

const findBilledLine = async (tx, companyId, timeEntryId) => {
  const item = await tx.billableItem.findFirst({
    where: { companyId, timeEntryId, voidedAt: null, adjustmentId: null },
    include: {
      allocations: {
        where: { releasedAt: null },
        include: { invoiceLine: { include: { invoice: true } } },
      },
    },
  });
  if (!item) return null;
  const allocation = (item.allocations || []).find((row) => {
    const invoice = row.invoiceLine?.invoice;
    return invoice && !invoice.deletedAt && invoice.kind === "invoice" && ["finalized", "sent", "paid"].includes(invoice.status);
  });
  if (!allocation) return null;
  return { item, allocation, invoice: allocation.invoiceLine.invoice, invoiceLine: allocation.invoiceLine };
};

const listAdjustments = async (auth, query = {}) => {
  requireRead(auth);
  const where = { companyId: auth.companyId };
  if (query.timeEntryId) where.timeEntryId = query.timeEntryId;
  if (query.payrollExportId) where.payrollExportId = query.payrollExportId;
  if (query.invoiceId) where.invoiceId = query.invoiceId;
  const rows = await prisma.financialAdjustment.findMany({
    where,
    include: ADJUSTMENT_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map((row) => serializeAdjustment(row, auth));
};

const getAdjustment = async (auth, id) => {
  requireRead(auth);
  const row = await prisma.financialAdjustment.findFirst({
    where: { id, companyId: auth.companyId },
    include: ADJUSTMENT_INCLUDE,
  });
  if (!row) throw new ApiError(404, "Adjustment not found");
  return serializeAdjustment(row, auth);
};

const listPayrollAdjustmentCandidates = async (auth) => {
  if (!capabilitiesFor(auth).exportPayroll) throw new ApiError(403, "Insufficient permission");
  const rows = await prisma.financialAdjustment.findMany({
    where: {
      companyId: auth.companyId,
      domain: { in: ["payroll", "both"] },
      status: "recorded",
      resultPayrollExportLineId: null,
      payrollLines: { none: { releasedAt: null } },
    },
    include: ADJUSTMENT_INCLUDE,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows
    .filter((row) => row.minutesDelta !== 0 || Number(row.amountDelta) !== 0)
    .map((row) => serializeAdjustment(row, auth));
};

const priorAdjustments = async (tx, companyId, timeEntryId, domains, link) =>
  tx.financialAdjustment.findMany({
    where: {
      companyId,
      timeEntryId,
      domain: { in: domains },
      ...link,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

const reduceUnallocatedBilling = async (tx, companyId, timeEntryId, minutesToRemove) => {
  let left = minutesToRemove;
  const items = await tx.billableItem.findMany({
    where: { companyId, timeEntryId, adjustmentId: { not: null }, voidedAt: null },
    include: { allocations: { where: { releasedAt: null } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  for (const item of items) {
    if (left <= 0) break;
    const allocated = (item.allocations || []).reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    const free = Number(item.quantity) - allocated;
    if (free <= 0) continue;
    const take = Math.min(free, left);
    const nextQuantity = Number(item.quantity) - take;
    if (nextQuantity <= 0 && allocated === 0) {
      await tx.billableItem.update({
        where: { id: item.id },
        data: { voidedAt: new Date() },
      });
    } else {
      await tx.billableItem.update({
        where: { id: item.id },
        data: {
          quantity: nextQuantity,
          amount: timeAmount(nextQuantity, item.unitPrice),
        },
      });
    }
    left -= take;
  }
};

const createAdjustment = async (auth, body, req) => {
  requireCreate(auth);
  const reason = String(body.reason || "").trim();
  if (!reason) throw new ApiError(400, "A reason is required");

  const created = await prisma.$transaction(async (tx) => {
    await lockEntry(tx, auth.companyId, body.timeEntryId);
    const entry = await tx.timeEntry.findFirst({
      where: tenantWhere(auth.companyId, { id: body.timeEntryId }),
    });
    if (!entry) throw new ApiError(404, "Time entry not found");
    if (entry.approvalStatus !== "approved") {
      throw new ApiError(409, "Only an approved time entry can be adjusted");
    }

    const exportedLine = await findExportedLine(tx, auth.companyId, entry.id);
    const billed = await findBilledLine(tx, auth.companyId, entry.id);
    const exported = Boolean(exportedLine) || ["exported", "adjusted"].includes(entry.payrollStatus);
    const billedNow = Boolean(billed) || ["billed", "partially_billed"].includes(entry.billingStatus);

    if (!exported && !billedNow) {
      throw new ApiError(409, "Adjustments apply after payroll export or invoicing");
    }

    let domain = body.domain;
    if (!domain) {
      if (exported && billedNow) domain = "both";
      else if (exported) domain = "payroll";
      else domain = "billing";
    }
    if ((domain === "payroll" || domain === "both") && !exported) {
      throw new ApiError(409, "Payroll adjustment requires an exported time entry");
    }
    if ((domain === "billing" || domain === "both") && !billedNow) {
      throw new ApiError(409, "Billing adjustment requires a billed time entry");
    }

    const billedMinutes = billed?.invoiceLine ? Number(billed.invoiceLine.quantity) : null;
    const payrollBaseMinutes = exportedLine ? exportedLine.minutes : approvedMinutesFromEntry(entry);
    const priorPayroll =
      domain === "billing" || !exportedLine
        ? []
        : await priorAdjustments(tx, auth.companyId, entry.id, ["payroll", "both"], {
            payrollExportLineId: exportedLine.id,
          });
    const priorBilling =
      domain === "payroll" || !billed?.invoiceLine
        ? []
        : await priorAdjustments(tx, auth.companyId, entry.id, ["billing", "both"], {
            invoiceLineId: billed.invoiceLine.id,
          });
    const lastPayroll = priorPayroll[priorPayroll.length - 1] || null;
    const lastBilling = priorBilling[priorBilling.length - 1] || null;
    const payrollBaselineMinutes = lastPayroll ? lastPayroll.correctedMinutes : payrollBaseMinutes;
    const billingBaselineMinutes = lastBilling ? lastBilling.correctedMinutes : billedMinutes;
    const originalMinutes = domain === "billing" ? billingBaselineMinutes : payrollBaselineMinutes;
    if (originalMinutes == null || !Number.isFinite(Number(originalMinutes))) {
      throw new ApiError(409, "Original minutes are missing");
    }
    if ((domain === "billing" || domain === "both") && (billingBaselineMinutes == null || !Number.isFinite(Number(billingBaselineMinutes)))) {
      throw new ApiError(409, "Original minutes are missing");
    }

    const kind = body.kind || "correction";
    const correctedMinutes = kind === "reversal" ? 0 : body.correctedMinutes ?? originalMinutes;
    if (!Number.isInteger(correctedMinutes) || correctedMinutes < 0) {
      throw new ApiError(400, "Corrected minutes are invalid");
    }

    const originalPayrollRate = lastPayroll?.correctedHourlyRate ?? (exportedLine ? exportedLine.hourlyRate : entry.hourlyRateInternal);
    const originalBillingRate = billed?.invoiceLine?.unitPrice ?? entry.hourlyRateCustomer;
    const correctedHourlyRate =
      body.correctedHourlyRate != null
        ? body.correctedHourlyRate
        : domain === "billing"
          ? originalBillingRate
          : originalPayrollRate;

    const payrollMinutesDelta = correctedMinutes - Number(payrollBaselineMinutes || 0);
    const billingMinutesDelta =
      billingBaselineMinutes == null ? null : correctedMinutes - Number(billingBaselineMinutes);
    const minutesDelta = domain === "billing" ? billingMinutesDelta : payrollMinutesDelta;
    const payrollBaselineAmount =
      originalPayrollRate == null
        ? 0
        : priorPayroll.length === 0 && exportedLine
          ? Number(exportedLine.lineAmount)
          : lineAmountFromSnapshot(payrollBaselineMinutes, originalPayrollRate) || 0;
    const payrollAmount =
      originalPayrollRate == null
        ? 0
        : money((lineAmountFromSnapshot(correctedMinutes, correctedHourlyRate ?? originalPayrollRate) || 0) - payrollBaselineAmount);
    const billingAmount =
      originalBillingRate == null || billingBaselineMinutes == null
        ? 0
        : money(timeAmount(correctedMinutes, originalBillingRate) - timeAmount(billingBaselineMinutes, originalBillingRate));

    const payrollChanged =
      payrollMinutesDelta !== 0 || Number(correctedHourlyRate ?? originalPayrollRate ?? 0) !== Number(originalPayrollRate ?? 0);
    const billingChanged = billingMinutesDelta !== 0;
    if (domain === "payroll" && !payrollChanged) throw new ApiError(409, "The correction does not change exported payroll");
    if (domain === "billing" && !billingChanged) throw new ApiError(409, "The correction does not change billed minutes");
    if (domain === "both" && !payrollChanged && !billingChanged) {
      throw new ApiError(409, "The correction does not change exported or billed values");
    }

    const row = await tx.financialAdjustment.create({
      data: {
        companyId: auth.companyId,
        domain,
        kind,
        timeEntryId: entry.id,
        payrollExportId: exportedLine?.payrollExportId || entry.payrollExportId || null,
        payrollExportLineId: exportedLine?.id || null,
        invoiceId: billed?.invoice?.id || null,
        invoiceLineId: billed?.invoiceLine?.id || null,
        originalMinutes,
        correctedMinutes,
        minutesDelta,
        billingOriginalMinutes: domain === "payroll" ? null : billingBaselineMinutes,
        billingMinutesDelta: domain === "payroll" ? null : billingMinutesDelta,
        originalHourlyRate: domain === "billing" ? originalBillingRate : originalPayrollRate,
        correctedHourlyRate: correctedHourlyRate == null ? null : correctedHourlyRate,
        amountDelta: domain === "billing" ? billingAmount : payrollAmount,
        billingAmountDelta: domain === "payroll" ? null : billingAmount,
        reason,
        actorUserId: auth.userId,
        status: "recorded",
      },
      include: ADJUSTMENT_INCLUDE,
    });

    if ((domain === "payroll" || domain === "both") && exported && payrollChanged) {
      await tx.timeEntry.updateMany({
        where: tenantWhere(auth.companyId, { id: entry.id, payrollStatus: { in: ["exported", "adjusted"] } }),
        data: { payrollStatus: "adjusted" },
      });
    }

    if ((domain === "billing" || domain === "both") && billingMinutesDelta < 0) {
      await reduceUnallocatedBilling(tx, auth.companyId, entry.id, Math.abs(billingMinutesDelta));
    }

    if ((domain === "billing" || domain === "both") && billingMinutesDelta > 0 && billed?.item) {
      const quantity = billingMinutesDelta;
      const unitPrice = money(originalBillingRate || billed.item.unitPrice);
      const item = await tx.billableItem.create({
        data: {
          companyId: auth.companyId,
          sourceType: "time",
          timeEntryId: entry.id,
          adjustmentId: row.id,
          customerId: billed.item.customerId,
          workOrderId: billed.item.workOrderId,
          projectId: billed.item.projectId,
          machineId: billed.item.machineId,
          taskId: billed.item.taskId,
          quantity,
          unit: "minute",
          unitPrice,
          unitCost: billed.item.unitCost,
          amount: timeAmount(quantity, unitPrice),
          currency: billed.item.currency || "DKK",
          approvedAt: new Date(),
          description: `Justering: ${entry.description || "Tidsregistrering"}`,
        },
      });
      await tx.financialAdjustment.update({
        where: { id: row.id },
        data: { resultBillableItemId: item.id },
      });
      row.resultBillableItemId = item.id;
    }

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "financial_adjustment",
      entityId: row.id,
      details: {
        timeEntryId: entry.id,
        domain,
        kind,
        reason,
        minutesDelta,
        payrollExportId: row.payrollExportId,
        invoiceId: row.invoiceId,
      },
      ...auditCtx(req),
    });

    return tx.financialAdjustment.findFirst({
      where: { id: row.id, companyId: auth.companyId },
      include: ADJUSTMENT_INCLUDE,
    });
  });

  return serializeAdjustment(created, auth);
};

module.exports = {
  listAdjustments,
  getAdjustment,
  createAdjustment,
  listPayrollAdjustmentCandidates,
  canCreateAdjustment,
  serializeAdjustment,
};
