const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { capabilitiesFor } = require("../utils/accessControl");
const {
  moneyNumber,
  approvedMinutesFromEntry,
  lineAmountFromSnapshot,
  dateOnly,
  entryInPeriod,
  buildTemporaryPayrollCsv,
  checksumCsv,
  sumLineMinutes,
  sumLineAmounts,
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

const canExportPayroll = (auth) => Boolean(capabilitiesFor(auth).exportPayroll);
const canReadCostRates = (auth) => Boolean(capabilitiesFor(auth).readCostRates);

const requireExportPayroll = (auth) => {
  if (!canExportPayroll(auth)) throw new ApiError(403, "Insufficient permission");
};

const isUniqueConflict = (err) => err && err.code === "P2002";

const assertEarlierPayrollAdjustmentsIncluded = async (tx, companyId, exportId, adjustment) => {
  if (!adjustment?.payrollExportLineId) return;
  const earlier = await tx.financialAdjustment.findMany({
    where: {
      companyId,
      payrollExportLineId: adjustment.payrollExportLineId,
      domain: { in: ["payroll", "both"] },
      OR: [
        { createdAt: { lt: adjustment.createdAt } },
        { createdAt: adjustment.createdAt, id: { lt: adjustment.id } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const onExport = await tx.payrollExportLine.findMany({
    where: { companyId, payrollExportId: exportId, kind: "adjustment", releasedAt: null },
    select: { adjustmentId: true },
  });
  const included = new Set(onExport.map((row) => row.adjustmentId).filter(Boolean));
  for (const row of earlier) {
    if (row.resultPayrollExportLineId || row.status === "applied") continue;
    if (row.minutesDelta === 0 && Number(row.amountDelta || 0) === 0) continue;
    if (!included.has(row.id)) {
      throw new ApiError(409, "Earlier payroll adjustments for this export line must be included in the same export");
    }
  }
};

const lockCompanyPayroll = (tx, companyId) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`payroll:${companyId}`}, 0))`;

const lockEntries = async (tx, companyId, ids) => {
  const ordered = [...new Set(ids)].sort();
  for (const id of ordered) {
    await tx.$queryRaw`SELECT id FROM time_entries WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  }
};

const EXPORT_INCLUDE = {
  payrollPeriod: true,
  exportedBy: { select: { id: true, fullName: true } },
  lines: {
    where: { releasedAt: null },
    include: {
      timeEntry: {
      select: {
        id: true,
        startTime: true,
        durationMinutes: true,
        billingStatus: true,
        payrollStatus: true,
        user: { select: { fullName: true } },
      },
    },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
};

const loadPeriod = async (companyId, id, client = prisma) => {
  const period = await client.payrollPeriod.findFirst({
    where: tenantWhere(companyId, { id }),
    include: {
      exports: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        include: EXPORT_INCLUDE,
      },
    },
  });
  if (!period) throw new ApiError(404, "Payroll period not found");
  return period;
};

const loadExport = async (companyId, id, client = prisma) => {
  const row = await client.payrollExport.findFirst({
    where: tenantWhere(companyId, { id }),
    include: EXPORT_INCLUDE,
  });
  if (!row) throw new ApiError(404, "Payroll export not found");
  return row;
};

const companyTimezone = async (companyId, client = prisma) => {
  const company = await client.company.findFirst({
    where: { id: companyId, deletedAt: null },
    select: { timezone: true },
  });
  return company?.timezone || "UTC";
};

const serializeLine = (line, auth, extras = {}) => {
  const result = {
    id: line.id,
    payrollExportId: line.payrollExportId,
    timeEntryId: line.timeEntryId,
    userId: line.userId,
    userName: extras.userName || line.userNameSnapshot || line.timeEntry?.user?.fullName || null,
    kind: line.kind,
    adjustmentId: line.adjustmentId || null,
    minutes: line.minutes,
    startTime: extras.startTime || line.startTimeSnapshot || line.timeEntry?.startTime || null,
    billingStatus: line.timeEntry?.billingStatus || extras.billingStatus || null,
    payrollStatus: line.timeEntry?.payrollStatus || extras.payrollStatus || null,
    releasedAt: line.releasedAt,
    createdAt: line.createdAt,
  };
  if (canReadCostRates(auth)) {
    result.hourlyRate = moneyNumber(line.hourlyRate);
    result.lineAmount = moneyNumber(line.lineAmount);
  }
  return result;
};

const serializeExport = (row, auth) => {
  const activeLines = (row.lines || []).filter((line) => !line.releasedAt);
  const result = {
    id: row.id,
    payrollPeriodId: row.payrollPeriodId,
    periodStart: dateOnly(row.periodStart),
    periodEnd: dateOnly(row.periodEnd),
    status: row.status,
    exportedByUserId: row.exportedByUserId,
    exportedByName: row.exportedBy?.fullName || null,
    exportedAt: row.exportedAt,
    finalizedAt: row.finalizedAt,
    fileChecksum: row.fileChecksum,
    totalMinutes: row.totalMinutes,
    csvFormat: "temporary",
    lines: activeLines.map((line) => serializeLine(line, auth)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (canReadCostRates(auth)) {
    result.totalAmount = moneyNumber(row.totalAmount);
  }
  return result;
};

const serializePeriod = (row, auth) => ({
  id: row.id,
  periodStart: dateOnly(row.periodStart),
  periodEnd: dateOnly(row.periodEnd),
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  exports: (row.exports || []).map((item) => serializeExport(item, auth)),
});

const reservedEntryIds = async (companyId, client = prisma) => {
  const lines = await client.payrollExportLine.findMany({
    where: { companyId, kind: "original", releasedAt: null },
    select: { timeEntryId: true },
  });
  return new Set(lines.map((line) => line.timeEntryId));
};

const refreshExportTotals = async (tx, companyId, exportId) => {
  const lines = await tx.payrollExportLine.findMany({
    where: { companyId, payrollExportId: exportId, releasedAt: null },
  });
  return tx.payrollExport.update({
    where: { id: exportId },
    data: {
      totalMinutes: sumLineMinutes(lines),
      totalAmount: sumLineAmounts(lines),
    },
    include: EXPORT_INCLUDE,
  });
};

const listPeriods = async (auth) => {
  requireExportPayroll(auth);
  const rows = await prisma.payrollPeriod.findMany({
    where: tenantWhere(auth.companyId),
    include: {
      exports: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        include: EXPORT_INCLUDE,
      },
    },
    orderBy: [{ periodStart: "desc" }, { createdAt: "desc" }],
  });
  return rows.map((row) => serializePeriod(row, auth));
};

const getPeriod = async (auth, id) => {
  requireExportPayroll(auth);
  return serializePeriod(await loadPeriod(auth.companyId, id), auth);
};

const createPeriod = async (auth, body, req) => {
  requireExportPayroll(auth);
  const created = await prisma.$transaction(async (tx) => {
    await lockCompanyPayroll(tx, auth.companyId);
    const overlap = await tx.payrollPeriod.findFirst({
      where: {
        companyId: auth.companyId,
        deletedAt: null,
        status: "open",
        periodStart: { lte: new Date(`${body.periodEnd}T00:00:00.000Z`) },
        periodEnd: { gte: new Date(`${body.periodStart}T00:00:00.000Z`) },
      },
    });
    if (overlap) throw new ApiError(409, "Payroll period overlaps an existing period");

    const row = await tx.payrollPeriod.create({
      data: {
        companyId: auth.companyId,
        periodStart: new Date(`${body.periodStart}T00:00:00.000Z`),
        periodEnd: new Date(`${body.periodEnd}T00:00:00.000Z`),
        status: "open",
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "payroll_period",
      entityId: row.id,
      details: { periodStart: body.periodStart, periodEnd: body.periodEnd },
      ...auditCtx(req),
    });

    return row;
  });

  return serializePeriod(await loadPeriod(auth.companyId, created.id), auth);
};

const listCandidates = async (auth, query) => {
  requireExportPayroll(auth);
  const period = await loadPeriod(auth.companyId, query.payrollPeriodId);
  if (period.status !== "open") return [];
  const timezone = await companyTimezone(auth.companyId);
  const reserved = await reservedEntryIds(auth.companyId);

  const entries = await prisma.timeEntry.findMany({
    where: tenantWhere(auth.companyId, {
      approvalStatus: "approved",
      payrollStatus: "eligible",
      migrationHoldReason: null,
    }),
    include: { user: { select: { id: true, fullName: true } } },
    orderBy: [{ startTime: "asc" }, { id: "asc" }],
  });

  return entries
    .filter((entry) => !reserved.has(entry.id))
    .filter((entry) => entryInPeriod(entry, period.periodStart, period.periodEnd, timezone))
    .map((entry) => {
      const minutes = approvedMinutesFromEntry(entry);
      const result = {
        id: entry.id,
        userId: entry.userId,
        userName: entry.user?.fullName || null,
        startTime: entry.startTime,
        approvedMinutes: minutes,
        billingStatus: entry.billingStatus,
        payrollStatus: entry.payrollStatus,
        approvalStatus: entry.approvalStatus,
      };
      if (canReadCostRates(auth)) {
        result.hourlyRateInternal = moneyNumber(entry.hourlyRateInternal);
        result.costAmount =
          minutes == null || entry.hourlyRateInternal == null
            ? null
            : lineAmountFromSnapshot(minutes, entry.hourlyRateInternal);
      }
      return result;
    });
};

const createExport = async (auth, body, req) => {
  requireExportPayroll(auth);
  const created = await prisma.$transaction(async (tx) => {
    await lockCompanyPayroll(tx, auth.companyId);
    const period = await tx.payrollPeriod.findFirst({
      where: tenantWhere(auth.companyId, { id: body.payrollPeriodId }),
    });
    if (!period) throw new ApiError(404, "Payroll period not found");
    if (period.status !== "open") throw new ApiError(409, "Payroll period is closed");

    const existingDraft = await tx.payrollExport.findFirst({
      where: tenantWhere(auth.companyId, { payrollPeriodId: period.id, status: "draft" }),
    });
    if (existingDraft) throw new ApiError(409, "A draft payroll export already exists for this period");

    const existingFinal = await tx.payrollExport.findFirst({
      where: tenantWhere(auth.companyId, { payrollPeriodId: period.id, status: { in: ["finalized", "sent"] } }),
    });
    if (existingFinal) throw new ApiError(409, "This payroll period already has a finalized export");

    const row = await tx.payrollExport.create({
      data: {
        companyId: auth.companyId,
        payrollPeriodId: period.id,
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        status: "draft",
        exportedByUserId: auth.userId,
        totalMinutes: 0,
        totalAmount: 0,
        metadata: { csvFormat: "temporary" },
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "payroll_export",
      entityId: row.id,
      details: { payrollPeriodId: period.id, status: "draft" },
      ...auditCtx(req),
    });

    return row;
  });

  return serializeExport(await loadExport(auth.companyId, created.id), auth);
};

const getExport = async (auth, id) => {
  requireExportPayroll(auth);
  return serializeExport(await loadExport(auth.companyId, id), auth);
};

const addLines = async (auth, exportId, body, req) => {
  requireExportPayroll(auth);
  try {
    const updated = await prisma.$transaction(async (tx) => {
      await lockCompanyPayroll(tx, auth.companyId);
      const exp = await tx.payrollExport.findFirst({
        where: tenantWhere(auth.companyId, { id: exportId }),
      });
      if (!exp) throw new ApiError(404, "Payroll export not found");
      if (exp.status !== "draft") throw new ApiError(409, "Only a draft payroll export can be changed");

      const period = await tx.payrollPeriod.findFirst({
        where: tenantWhere(auth.companyId, { id: exp.payrollPeriodId }),
      });
      if (!period || period.status !== "open") throw new ApiError(409, "Payroll period is closed");

      const timezone = await companyTimezone(auth.companyId, tx);
      await lockEntries(tx, auth.companyId, body.timeEntryIds);

      for (const timeEntryId of body.timeEntryIds) {
        const entry = await tx.timeEntry.findFirst({
          where: tenantWhere(auth.companyId, { id: timeEntryId }),
        });
        if (!entry) throw new ApiError(404, "Time entry not found");
        if (entry.approvalStatus !== "approved") {
          throw new ApiError(409, "Only approved time entries can be added to payroll");
        }
        if (entry.payrollStatus !== "eligible") {
          throw new ApiError(409, "Time entry is not eligible for payroll");
        }
        if (entry.migrationHoldReason) {
          throw new ApiError(409, "Time entry is held for manual review");
        }
        if (!entryInPeriod(entry, period.periodStart, period.periodEnd, timezone)) {
          throw new ApiError(409, "Time entry is outside the payroll period");
        }

        const minutes = approvedMinutesFromEntry(entry);
        if (minutes == null) throw new ApiError(409, "Approved minutes are missing on the stored time entry");
        if (entry.hourlyRateInternal == null) {
          throw new ApiError(409, "Approved cost snapshot is missing on the time entry");
        }
        const lineAmount = lineAmountFromSnapshot(minutes, entry.hourlyRateInternal);
        if (lineAmount == null) throw new ApiError(409, "Approved cost snapshot is invalid");

        const reserved = await tx.payrollExportLine.findFirst({
          where: {
            companyId: auth.companyId,
            timeEntryId,
            kind: "original",
            releasedAt: null,
          },
        });
        if (reserved) throw new ApiError(409, "Time entry is already reserved or exported for payroll");

        const worker = await tx.user.findFirst({
          where: { id: entry.userId, companyId: auth.companyId, deletedAt: null },
          select: { fullName: true },
        });

        await tx.payrollExportLine.create({
          data: {
            companyId: auth.companyId,
            payrollExportId: exp.id,
            timeEntryId: entry.id,
            userId: entry.userId,
            kind: "original",
            minutes,
            hourlyRate: entry.hourlyRateInternal,
            lineAmount,
            userNameSnapshot: worker?.fullName || null,
            startTimeSnapshot: entry.startTime,
          },
        });
      }

      const row = await refreshExportTotals(tx, auth.companyId, exp.id);

      await recordAuditLog({
        tx,
        companyId: auth.companyId,
        actorUserId: auth.userId,
        action: "update",
        entityType: "payroll_export",
        entityId: exp.id,
        details: { addedTimeEntryIds: body.timeEntryIds, totalMinutes: row.totalMinutes },
        ...auditCtx(req),
      });

      return row;
    });
    return serializeExport(updated, auth);
  } catch (err) {
    if (isUniqueConflict(err)) throw new ApiError(409, "Time entry is already reserved or exported for payroll");
    throw err;
  }
};

const removeLine = async (auth, exportId, lineId, req) => {
  requireExportPayroll(auth);
  const updated = await prisma.$transaction(async (tx) => {
    await lockCompanyPayroll(tx, auth.companyId);
    const exp = await tx.payrollExport.findFirst({
      where: tenantWhere(auth.companyId, { id: exportId }),
    });
    if (!exp) throw new ApiError(404, "Payroll export not found");
    if (exp.status !== "draft") throw new ApiError(409, "Only a draft payroll export can be changed");

    const line = await tx.payrollExportLine.findFirst({
      where: { id: lineId, companyId: auth.companyId, payrollExportId: exportId, releasedAt: null },
    });
    if (!line) throw new ApiError(404, "Payroll export line not found");

    await tx.payrollExportLine.update({
      where: { id: line.id },
      data: { releasedAt: new Date(), releasedByUserId: auth.userId },
    });

    const row = await refreshExportTotals(tx, auth.companyId, exp.id);

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "payroll_export",
      entityId: exp.id,
      details: { releasedLineId: line.id, timeEntryId: line.timeEntryId, totalMinutes: row.totalMinutes },
      ...auditCtx(req),
    });

    return row;
  });
  return serializeExport(updated, auth);
};

const addAdjustmentLines = async (auth, exportId, body, req) => {
  requireExportPayroll(auth);
  try {
    const updated = await prisma.$transaction(async (tx) => {
      await lockCompanyPayroll(tx, auth.companyId);
      const exp = await tx.payrollExport.findFirst({
        where: tenantWhere(auth.companyId, { id: exportId }),
      });
      if (!exp) throw new ApiError(404, "Payroll export not found");
      if (exp.status !== "draft") throw new ApiError(409, "Only a draft payroll export can be changed");

      const period = await tx.payrollPeriod.findFirst({
        where: tenantWhere(auth.companyId, { id: exp.payrollPeriodId }),
      });
      if (!period || period.status !== "open") throw new ApiError(409, "Payroll period is closed");

      for (const adjustmentId of body.adjustmentIds) {
        const adjustment = await tx.financialAdjustment.findFirst({
          where: { id: adjustmentId, companyId: auth.companyId },
        });
        if (!adjustment) throw new ApiError(404, "Adjustment not found");
        if (!["payroll", "both"].includes(adjustment.domain)) {
          throw new ApiError(409, "Only a payroll adjustment can be exported");
        }
        if (adjustment.resultPayrollExportLineId) {
          throw new ApiError(409, "Adjustment minutes are already reserved or exported");
        }
        const reserved = await tx.payrollExportLine.findFirst({
          where: { companyId: auth.companyId, adjustmentId, releasedAt: null },
        });
        if (reserved) throw new ApiError(409, "Adjustment minutes are already reserved or exported");

        const entry = await tx.timeEntry.findFirst({
          where: tenantWhere(auth.companyId, { id: adjustment.timeEntryId }),
        });
        if (!entry) throw new ApiError(404, "Time entry not found");
        await lockEntries(tx, auth.companyId, [entry.id]);

        const originalLine = adjustment.payrollExportLineId
          ? await tx.payrollExportLine.findFirst({
              where: { id: adjustment.payrollExportLineId, companyId: auth.companyId },
            })
          : null;
        const hourlyRate = adjustment.correctedHourlyRate ?? originalLine?.hourlyRate ?? entry.hourlyRateInternal;
        if (hourlyRate == null) throw new ApiError(409, "Approved cost snapshot is missing on the time entry");

        const worker = await tx.user.findFirst({
          where: { id: entry.userId, companyId: auth.companyId, deletedAt: null },
          select: { fullName: true },
        });

        await tx.payrollExportLine.create({
          data: {
            companyId: auth.companyId,
            payrollExportId: exp.id,
            timeEntryId: entry.id,
            userId: entry.userId,
            kind: "adjustment",
            adjustmentId: adjustment.id,
            minutes: adjustment.minutesDelta,
            hourlyRate,
            lineAmount: adjustment.amountDelta,
            userNameSnapshot: worker?.fullName || originalLine?.userNameSnapshot || null,
            startTimeSnapshot: originalLine?.startTimeSnapshot || entry.startTime,
          },
        });
      }

      const reservedAdjustments = await tx.payrollExportLine.findMany({
        where: { companyId: auth.companyId, payrollExportId: exp.id, kind: "adjustment", releasedAt: null },
      });
      for (const line of reservedAdjustments) {
        const adjustment = await tx.financialAdjustment.findFirst({
          where: { id: line.adjustmentId, companyId: auth.companyId },
        });
        await assertEarlierPayrollAdjustmentsIncluded(tx, auth.companyId, exp.id, adjustment);
      }

      const row = await refreshExportTotals(tx, auth.companyId, exp.id);
      await recordAuditLog({
        tx,
        companyId: auth.companyId,
        actorUserId: auth.userId,
        action: "update",
        entityType: "payroll_export",
        entityId: exp.id,
        details: { addedAdjustmentIds: body.adjustmentIds, totalMinutes: row.totalMinutes },
        ...auditCtx(req),
      });
      return row;
    });
    return serializeExport(updated, auth);
  } catch (err) {
    if (isUniqueConflict(err)) throw new ApiError(409, "Adjustment minutes are already reserved or exported");
    throw err;
  }
};

const csvLinesForExport = async (companyId, exportId, client = prisma) => {
  const lines = await client.payrollExportLine.findMany({
    where: { companyId, payrollExportId: exportId, releasedAt: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return lines.map((line) => ({
    timeEntryId: line.timeEntryId,
    userId: line.userId,
    userName: line.userNameSnapshot || "",
    startTime: line.startTimeSnapshot ? new Date(line.startTimeSnapshot).toISOString() : "",
    minutes: line.minutes,
    hourlyRate: moneyNumber(line.hourlyRate),
    lineAmount: moneyNumber(line.lineAmount),
  }));
};

const finalizeExport = async (auth, exportId, req) => {
  requireExportPayroll(auth);
  const finalized = await prisma.$transaction(async (tx) => {
    await lockCompanyPayroll(tx, auth.companyId);
    const exp = await tx.payrollExport.findFirst({
      where: tenantWhere(auth.companyId, { id: exportId }),
    });
    if (!exp) throw new ApiError(404, "Payroll export not found");
    if (exp.status !== "draft") throw new ApiError(409, "Payroll export is already finalized");

    const lines = await tx.payrollExportLine.findMany({
      where: { companyId: auth.companyId, payrollExportId: exp.id, releasedAt: null },
    });
    const originalLines = lines.filter((line) => line.kind === "original");
    const adjustmentLines = lines.filter((line) => line.kind === "adjustment");
    if (lines.length === 0) throw new ApiError(409, "A payroll export needs at least one approved entry");

    await lockEntries(
      tx,
      auth.companyId,
      lines.map((line) => line.timeEntryId)
    );

    for (const line of originalLines) {
      const entry = await tx.timeEntry.findFirst({
        where: tenantWhere(auth.companyId, { id: line.timeEntryId }),
      });
      if (!entry) throw new ApiError(409, "Time entry is missing");
      const storedMinutes = approvedMinutesFromEntry(entry);
      if (storedMinutes !== line.minutes) {
        throw new ApiError(409, "Stored approved minutes no longer match the payroll line");
      }
      if (entry.approvalStatus !== "approved") {
        throw new ApiError(409, "Only approved time entries can be exported");
      }
      if (!line.userNameSnapshot || !line.startTimeSnapshot) {
        const worker = await tx.user.findFirst({
          where: { id: entry.userId, companyId: auth.companyId, deletedAt: null },
          select: { fullName: true },
        });
        await tx.payrollExportLine.update({
          where: { id: line.id },
          data: {
            userNameSnapshot: line.userNameSnapshot || worker?.fullName || null,
            startTimeSnapshot: line.startTimeSnapshot || entry.startTime,
          },
        });
      }
    }

    const csv = buildTemporaryPayrollCsv(await csvLinesForExport(auth.companyId, exp.id, tx));
    const totalMinutes = sumLineMinutes(lines);
    const totalAmount = sumLineAmounts(lines);

    const row = await tx.payrollExport.update({
      where: { id: exp.id },
      data: {
        status: "finalized",
        finalizedAt: new Date(),
        fileChecksum: checksumCsv(csv),
        totalMinutes,
        totalAmount,
        metadata: { csvFormat: "temporary", csvContent: csv },
      },
    });

    for (const line of originalLines) {
      const changed = await tx.timeEntry.updateMany({
        where: tenantWhere(auth.companyId, {
          id: line.timeEntryId,
          approvalStatus: "approved",
          payrollStatus: "eligible",
        }),
        data: {
          payrollStatus: "exported",
          payrollExportId: exp.id,
        },
      });
      if (changed.count !== 1) throw new ApiError(409, "Time entry was changed by another request");
    }

    for (const line of adjustmentLines) {
      if (!line.adjustmentId) throw new ApiError(409, "Adjustment payroll line is missing its adjustment");
      const adjustment = await tx.financialAdjustment.findFirst({
        where: { id: line.adjustmentId, companyId: auth.companyId },
      });
      if (!adjustment) throw new ApiError(409, "Adjustment is missing");
      await assertEarlierPayrollAdjustmentsIncluded(tx, auth.companyId, exp.id, adjustment);
      if (adjustment.resultPayrollExportLineId && adjustment.resultPayrollExportLineId !== line.id) {
        throw new ApiError(409, "Adjustment minutes are already reserved or exported");
      }
      await tx.financialAdjustment.update({
        where: { id: adjustment.id },
        data: {
          status: "applied",
          appliedAt: new Date(),
          resultPayrollExportLineId: line.id,
        },
      });
    }

    if (exp.payrollPeriodId) {
      await tx.payrollPeriod.update({
        where: { id: exp.payrollPeriodId },
        data: { status: "closed" },
      });
    }

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "payroll_export",
      entityId: exp.id,
      details: { status: "finalized", totalMinutes, lineCount: lines.length },
      ...auditCtx(req),
    });

    return row;
  });

  return serializeExport(await loadExport(auth.companyId, finalized.id), auth);
};

const exportCsv = async (auth, exportId) => {
  requireExportPayroll(auth);
  if (!canReadCostRates(auth)) throw new ApiError(403, "Insufficient permission");
  const exp = await loadExport(auth.companyId, exportId);
  const storedCsv = exp.metadata && typeof exp.metadata === "object" ? exp.metadata.csvContent : null;
  const finalized = exp.status === "finalized" || exp.status === "sent";
  const csv =
    finalized && typeof storedCsv === "string" && storedCsv.length > 0
      ? storedCsv
      : buildTemporaryPayrollCsv(await csvLinesForExport(auth.companyId, exp.id));
  const checksum = checksumCsv(csv);
  if (finalized && exp.fileChecksum && checksum !== exp.fileChecksum) {
    throw new ApiError(409, "Stored payroll CSV no longer matches the finalized checksum");
  }
  if (finalized && !exp.fileChecksum) {
    throw new ApiError(409, "Finalized payroll export is missing its checksum");
  }
  return {
    csv,
    filename: `payroll-${dateOnly(exp.periodStart)}-${dateOnly(exp.periodEnd)}-temporary.csv`,
    checksum: finalized ? exp.fileChecksum : checksum,
    format: "temporary",
  };
};

module.exports = {
  listPeriods,
  getPeriod,
  createPeriod,
  listCandidates,
  createExport,
  getExport,
  addLines,
  addAdjustmentLines,
  removeLine,
  finalizeExport,
  exportCsv,
};
