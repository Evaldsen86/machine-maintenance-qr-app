const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { notifyTimeEntrySubmitted } = require("../email/notificationService");
const { resolveForEntry } = require("../automation/lifecycle");
const {
  isAdmin,
  isLeader,
  isTechnician,
  canReadAllTimeEntries,
} = require("../utils/timeEntryRoles");
const {
  serializeTimeEntry,
  serializeTimeEntries,
  technicianCanEdit,
  approvedFinance,
  fieldsFromLegacyStatus,
  computeLegacyStatus,
} = require("../utils/timeEntryStatus");
const { snapshotRatesForApproval } = require("./rateService");
const { capabilitiesFor } = require("../utils/accessControl");
const { applyTimeEntryPartDelta } = require("./inventoryService");
const invoiceService = require("./invoiceService");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const ENTRY_INCLUDE = {
  user: { select: { id: true, fullName: true, email: true } },
  machine: { select: { id: true, name: true } },
  task: { select: { id: true, title: true } },
  archivedBy: { select: { id: true, fullName: true } },
  parts: { where: { deletedAt: null } },
};

const RUNNING_WHERE = {
  approvalStatus: "running",
  endTime: null,
};

const computeDuration = (startTime, endTime, breakMinutes = 0) => {
  const ms = new Date(endTime).getTime() - new Date(startTime).getTime();
  if (ms < 0) throw new ApiError(400, "End time must be after start time");
  return Math.max(0, Math.round(ms / 60000) - breakMinutes);
};

const splitBillable = (durationMinutes, billableMinutes) => {
  const billable = Math.min(billableMinutes ?? durationMinutes, durationMinutes);
  return {
    billableMinutes: billable,
    nonBillableMinutes: Math.max(0, durationMinutes - billable),
  };
};

const assertTechnician = (auth) => {
  if (!isTechnician(auth)) throw new ApiError(403, "Technician access required");
};

const assertLeader = (auth) => {
  if (!isLeader(auth)) throw new ApiError(403, "Leader access required");
};

const assertAdmin = (auth) => {
  if (!isAdmin(auth)) throw new ApiError(403, "Admin access required");
};

const loadEntry = async (companyId, id) => {
  const entry = await prisma.timeEntry.findFirst({
    where: tenantWhere(companyId, { id }),
    include: ENTRY_INCLUDE,
  });
  if (!entry) throw new ApiError(404, "Time entry not found");
  return entry;
};

const assertOwnOrLeader = (auth, entry) => {
  if (entry.userId === auth.userId) return;
  if (canReadAllTimeEntries(auth)) return;
  throw new ApiError(403, "Not allowed to access this time entry");
};

const assertCanEditAsTechnician = (auth, entry) => {
  if (entry.userId !== auth.userId) throw new ApiError(403, "Not your time entry");
  if (!technicianCanEdit(entry)) {
    const locked = entry.approvalStatus || entry.status;
    throw new ApiError(409, `Cannot edit time entry in status ${locked}`);
  }
};

const resolveMachineFromTask = async (companyId, taskId, machineId) => {
  if (!taskId) return machineId || null;
  const task = await prisma.task.findFirst({
    where: tenantWhere(companyId, { id: taskId }),
    select: { id: true, machineId: true },
  });
  if (!task) throw new ApiError(404, "Task not found");
  if (machineId && machineId !== task.machineId) {
    throw new ApiError(400, "machineId does not match task machine");
  }
  return task.machineId;
};

const resolveTaskBillingLinks = async (companyId, taskId) => {
  if (!taskId) return { workOrderId: null, customerId: null };
  const task = await prisma.task.findFirst({
    where: tenantWhere(companyId, { id: taskId }),
    select: { workOrderId: true, workOrder: { select: { customerId: true } } },
  });
  if (!task) throw new ApiError(404, "Task not found");
  return {
    workOrderId: task.workOrderId || null,
    customerId: task.workOrder?.customerId || null,
  };
};

const moneyNumber = (value) => {
  if (value == null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
};

const auditCtx = (req) => ({
  ipAddress: req.ip,
  userAgent: req.get("user-agent"),
});

const serializePartRow = (row) => ({
  id: row.id,
  inventoryPartId: row.inventoryPartId,
  name: row.name,
  partNumber: row.partNumber || "",
  quantity: Number(row.quantity),
  unitPrice: Number(row.unitPrice),
  totalPrice: Number(row.lineTotal),
});

const loadActiveParts = (tx, companyId, timeEntryId) =>
  tx.timeEntryPart.findMany({
    where: tenantWhere(companyId, { timeEntryId }),
  });

const partsRevisionOf = (entry) => {
  const meta = entry?.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata) ? entry.metadata : {};
  const revision = Number(meta.partsRevision);
  return Number.isFinite(revision) ? revision : 0;
};

const replaceTimeEntryParts = async (tx, auth, timeEntryId, parts, partsRevision) => {
  if (parts === undefined) return;
  const current = await tx.timeEntry.findFirst({
    where: tenantWhere(auth.companyId, { id: timeEntryId }),
    select: { metadata: true },
  });
  if (partsRevision != null && partsRevision <= partsRevisionOf(current)) return;
  const before = await loadActiveParts(tx, auth.companyId, timeEntryId);
  await tx.timeEntryPart.updateMany({
    where: tenantWhere(auth.companyId, { timeEntryId }),
    data: { deletedAt: new Date() },
  });
  if (parts?.length) {
    for (const part of parts) {
      const quantity = part.quantity ?? 1;
      const unitPrice = part.unitPrice ?? 0;
      await tx.timeEntryPart.create({
        data: {
          companyId: auth.companyId,
          timeEntryId,
          inventoryPartId: part.inventoryPartId || null,
          name: part.name,
          partNumber: part.partNumber || null,
          quantity,
          unitPrice,
          lineTotal: quantity * unitPrice,
        },
      });
    }
  }
  await applyTimeEntryPartDelta(tx, auth, timeEntryId, before, parts || []);
  if (partsRevision != null) {
    const meta = current?.metadata && typeof current.metadata === "object" && !Array.isArray(current.metadata) ? current.metadata : {};
    await tx.timeEntry.update({
      where: { id: timeEntryId },
      data: { metadata: { ...meta, partsRevision } },
    });
  }
};

const enrichSerializedEntry = (entry, auth) => {
  const serialized = serializeTimeEntry(entry);
  if (!serialized) return serialized;
  const machineName = entry.machine?.name || null;
  const parts = entry.parts?.map(serializePartRow) || [];
  const result = {
    ...serialized,
    machineName,
    parts,
    partsRevision: partsRevisionOf(entry),
    userName: entry.user?.fullName || null,
    archivedBy: entry.archivedBy?.fullName || null,
    hourlyRateCustomer: moneyNumber(serialized.hourlyRateCustomer),
  };
  if (auth && capabilitiesFor(auth).readCostRates) {
    result.hourlyRateInternal = moneyNumber(serialized.hourlyRateInternal);
  } else {
    delete result.hourlyRateInternal;
  }
  return result;
};

const attachInvoiceLinks = async (entry, auth) => {
  if (!entry || !auth || !invoiceService.canReadInvoices(auth)) return entry;
  const invoices = await invoiceService.invoiceLinksForTimeEntry(auth.companyId, entry.id);
  return { ...entry, invoices };
};

const enrichSerializedEntries = (entries, auth) => (entries || []).map((entry) => enrichSerializedEntry(entry, auth));

const enrichSerializedEntriesWithInvoices = async (entries, auth) => {
  const rows = enrichSerializedEntries(entries, auth);
  if (!auth || !invoiceService.canReadInvoices(auth)) return rows;
  return Promise.all(rows.map((entry) => attachInvoiceLinks(entry, auth)));
};

const isUniqueConflict = (err) => err && err.code === "P2002";

const conditionalUpdate = async (tx, { id, companyId, where, data }) => {
  const result = await tx.timeEntry.updateMany({
    where: tenantWhere(companyId, { id, ...where }),
    data,
  });
  if (result.count !== 1) {
    throw new ApiError(409, "Time entry was changed by another request");
  }
  return tx.timeEntry.findFirst({
    where: tenantWhere(companyId, { id }),
    include: ENTRY_INCLUDE,
  });
};

const findRunningTimer = (companyId, userId) =>
  prisma.timeEntry.findFirst({
    where: tenantWhere(companyId, { userId, ...RUNNING_WHERE }),
  });

const startTimer = async (auth, body, req) => {
  assertTechnician(auth);

  const existingActive = await findRunningTimer(auth.companyId, auth.userId);
  if (existingActive) {
    throw new ApiError(409, "You already have an active time entry", { activeId: existingActive.id });
  }

  const machineId = await resolveMachineFromTask(auth.companyId, body.taskId, body.machineId);
  const taskLinks = await resolveTaskBillingLinks(auth.companyId, body.taskId);
  const customerId = body.customerId || taskLinks.customerId || null;

  if (body.machineId) {
    const machine = await prisma.machine.findFirst({
      where: tenantWhere(auth.companyId, { id: body.machineId }),
      select: { id: true },
    });
    if (!machine) throw new ApiError(404, "Machine not found");
  }

  if (customerId) {
    const customer = await prisma.customer.findFirst({
      where: tenantWhere(auth.companyId, { id: customerId }),
      select: { id: true },
    });
    if (!customer) throw new ApiError(404, "Customer not found");
  }

  if (body.offerId) {
    const offer = await prisma.offer.findFirst({
      where: tenantWhere(auth.companyId, { id: body.offerId }),
      select: { id: true },
    });
    if (!offer) throw new ApiError(404, "Offer not found");
  }

  try {
    const entry = await prisma.$transaction(async (tx) => {
      const created = await tx.timeEntry.create({
        data: {
          companyId: auth.companyId,
          userId: auth.userId,
          machineId,
          taskId: body.taskId || null,
          customerId,
          workOrderId: taskLinks.workOrderId,
          offerId: body.offerId || null,
          equipmentType: body.equipmentType || null,
          description: body.description || "",
          startTime: new Date(),
          status: "active",
          approvalStatus: "running",
          payrollStatus: "not_eligible",
          billingStatus: "not_billable",
          source: "timer",
        },
        include: ENTRY_INCLUDE,
      });

      await recordAuditLog({
        tx,
        companyId: auth.companyId,
        actorUserId: auth.userId,
        action: "create",
        entityType: "time_entry",
        entityId: created.id,
        machineId: created.machineId,
        taskId: created.taskId,
        details: { status: "active", approvalStatus: "running", source: "timer" },
        ...auditCtx(req),
      });

      return created;
    });

    return enrichSerializedEntry(entry, auth);
  } catch (err) {
    if (isUniqueConflict(err)) {
      const raced = await findRunningTimer(auth.companyId, auth.userId);
      throw new ApiError(409, "You already have an active time entry", raced ? { activeId: raced.id } : undefined);
    }
    throw err;
  }
};

const getActiveTimer = async (auth) => {
  assertTechnician(auth);
  const running = await prisma.timeEntry.findFirst({
    where: tenantWhere(auth.companyId, { userId: auth.userId, ...RUNNING_WHERE }),
    include: ENTRY_INCLUDE,
  });
  if (running) return enrichSerializedEntry(running, auth);

  // A stopped timer still uses legacy status "active" until it is submitted.
  const stopped = await prisma.timeEntry.findFirst({
    where: tenantWhere(auth.companyId, {
      userId: auth.userId,
      status: "active",
      endTime: { not: null },
      submittedAt: null,
    }),
    orderBy: { startTime: "desc" },
    include: ENTRY_INCLUDE,
  });
  return enrichSerializedEntry(stopped, auth);
};

const stopTimer = async (auth, id, body, req) => {
  assertTechnician(auth);
  const entry = await loadEntry(auth.companyId, id);
  assertCanEditAsTechnician(auth, entry);
  if (entry.approvalStatus !== "running" && !(entry.status === "active" && !entry.endTime)) {
    throw new ApiError(409, "Only active entries can be stopped");
  }

  const endTime = body.endTime ? new Date(body.endTime) : new Date();
  const breakMinutes = body.breakMinutes ?? entry.breakMinutes ?? 0;
  const durationMinutes = computeDuration(entry.startTime, endTime, breakMinutes);
  const { billableMinutes, nonBillableMinutes } = splitBillable(
    durationMinutes,
    body.billableMinutes ?? durationMinutes
  );

  const updated = await prisma.$transaction(async (tx) => {
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { approvalStatus: "running" },
      data: {
        endTime,
        durationMinutes,
        breakMinutes,
        billableMinutes,
        nonBillableMinutes,
        description: body.description ?? entry.description,
        technicianNotes: body.technicianNotes ?? entry.technicianNotes,
        // Design: running → draft. Legacy status stays "active" so existing
        // reminder rules and the machine-page reload path keep working.
        approvalStatus: "draft",
        status: "active",
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "status_change",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { action: "stop", durationMinutes, endTime: endTime.toISOString(), from: "running", to: "draft" },
      ...auditCtx(req),
    });

    await replaceTimeEntryParts(tx, auth, id, body.parts, body.partsRevision);

    await resolveForEntry(tx, row);

    return tx.timeEntry.findFirst({
      where: tenantWhere(auth.companyId, { id }),
      include: ENTRY_INCLUDE,
    });
  });

  return enrichSerializedEntry(updated, auth);
};

const submitTimeEntry = async (auth, id, req) => {
  assertTechnician(auth);
  const entry = await loadEntry(auth.companyId, id);

  const alreadySubmitted = entry.approvalStatus === "submitted" || entry.status === "submitted";
  if (!alreadySubmitted) {
    assertCanEditAsTechnician(auth, entry);
  } else if (entry.userId !== auth.userId) {
    throw new ApiError(403, "Not your time entry");
  }

  if (!["draft", "running", "correction_requested", "submitted"].includes(entry.approvalStatus) &&
      !["draft", "active", "correction_requested", "submitted"].includes(entry.status)) {
    throw new ApiError(409, `Cannot submit from status ${entry.approvalStatus || entry.status}`);
  }

  if (!entry.endTime && !alreadySubmitted) {
    throw new ApiError(400, "Stop the timer before submitting");
  }

  let durationMinutes = entry.durationMinutes;
  if (entry.endTime && entry.startTime) {
    durationMinutes = computeDuration(entry.startTime, entry.endTime, entry.breakMinutes);
  }
  if (durationMinutes == null || durationMinutes <= 0) {
    throw new ApiError(400, "Duration must be greater than zero to submit");
  }

  const { billableMinutes, nonBillableMinutes } = splitBillable(
    durationMinutes,
    entry.billableMinutes ?? durationMinutes
  );

  const fromStatus = alreadySubmitted ? "submitted" : entry.approvalStatus || entry.status;

  const updated = await prisma.$transaction(async (tx) => {
    const row = alreadySubmitted
      ? await tx.timeEntry.findFirst({
          where: tenantWhere(auth.companyId, { id }),
          include: ENTRY_INCLUDE,
        })
      : await conditionalUpdate(tx, {
          id,
          companyId: auth.companyId,
          where: { approvalStatus: { in: ["draft", "correction_requested"] } },
          data: {
            status: "submitted",
            approvalStatus: "submitted",
            submittedAt: new Date(),
            durationMinutes,
            billableMinutes,
            nonBillableMinutes,
          },
        });

    if (!alreadySubmitted) {
      await recordAuditLog({
        tx,
        companyId: auth.companyId,
        actorUserId: auth.userId,
        action: "submit",
        entityType: "time_entry",
        entityId: id,
        machineId: row.machineId,
        taskId: row.taskId,
        details: { from: fromStatus, to: "submitted", durationMinutes },
        ...auditCtx(req),
      });

      await resolveForEntry(tx, row);
    }

    return row;
  });

  if (fromStatus !== "submitted") {
    await notifyTimeEntrySubmitted(updated, auth, req);
  }

  return enrichSerializedEntry(updated, auth);
};

const approveTimeEntry = async (auth, id, body, req) => {
  assertLeader(auth);
  const entry = await loadEntry(auth.companyId, id);
  if (entry.approvalStatus !== "submitted" && entry.status !== "submitted") {
    throw new ApiError(409, "Only submitted entries can be approved");
  }
  if (entry.userId === auth.userId && !isAdmin(auth)) {
    throw new ApiError(403, "You cannot approve your own time entry");
  }

  const finance = approvedFinance(entry.billableMinutes);

  const updated = await prisma.$transaction(async (tx) => {
    const snapshot = await snapshotRatesForApproval(tx, entry);
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { approvalStatus: "submitted" },
      data: {
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: finance.payrollStatus,
        billingStatus: finance.billingStatus,
        approvedByUserId: auth.userId,
        approvedAt: new Date(),
        leaderNotes: body.leaderNotes ?? entry.leaderNotes,
        hourlyRateInternal: snapshot.hourlyRateInternal,
        hourlyRateCustomer: snapshot.hourlyRateCustomer,
        ...(snapshot.workOrderId && !entry.workOrderId ? { workOrderId: snapshot.workOrderId } : {}),
        ...(snapshot.customerId && !entry.customerId ? { customerId: snapshot.customerId } : {}),
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "approve",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { from: "submitted", to: "approved", payrollStatus: row.payrollStatus, billingStatus: row.billingStatus },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return row;
  });

  return attachInvoiceLinks(enrichSerializedEntry(updated, auth), auth);
};

const rejectTimeEntry = async (auth, id, body, req) => {
  assertLeader(auth);
  const entry = await loadEntry(auth.companyId, id);
  if (entry.approvalStatus !== "submitted" && entry.status !== "submitted") {
    throw new ApiError(409, "Only submitted entries can be rejected");
  }
  if (entry.userId === auth.userId && !isAdmin(auth)) {
    throw new ApiError(403, "You cannot reject your own time entry");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { approvalStatus: "submitted" },
      data: {
        status: "rejected",
        approvalStatus: "rejected",
        payrollStatus: "not_eligible",
        billingStatus: "not_billable",
        rejectedByUserId: auth.userId,
        rejectedAt: new Date(),
        leaderNotes: body.leaderNotes,
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "reject",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { from: "submitted", to: "rejected", leaderNotes: body.leaderNotes },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return row;
  });

  return enrichSerializedEntry(updated, auth);
};

const requestCorrection = async (auth, id, body, req) => {
  assertLeader(auth);
  const entry = await loadEntry(auth.companyId, id);
  if (entry.approvalStatus !== "submitted" && entry.status !== "submitted") {
    throw new ApiError(409, "Only submitted entries can be sent back for correction");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { approvalStatus: "submitted" },
      data: {
        status: "correction_requested",
        approvalStatus: "correction_requested",
        leaderNotes: body.leaderNotes,
        approvedByUserId: null,
        approvedAt: null,
        rejectedByUserId: null,
        rejectedAt: null,
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "status_change",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { from: "submitted", to: "correction_requested", leaderNotes: body.leaderNotes },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return row;
  });

  return enrichSerializedEntry(updated, auth);
};

const patchTimeEntry = async (auth, id, body, req) => {
  const entry = await loadEntry(auth.companyId, id);
  assertCanEditAsTechnician(auth, entry);

  const data = {};
  if (body.description !== undefined) data.description = body.description;
  if (body.technicianNotes !== undefined) data.technicianNotes = body.technicianNotes;
  if (body.breakMinutes !== undefined) data.breakMinutes = body.breakMinutes;
  if (body.machineId) {
    const machine = await prisma.machine.findFirst({
      where: tenantWhere(auth.companyId, { id: body.machineId }),
      select: { id: true },
    });
    if (!machine) throw new ApiError(404, "Machine not found");
  }
  if (body.taskId) {
    data.machineId = await resolveMachineFromTask(auth.companyId, body.taskId, body.machineId);
  } else if (body.machineId !== undefined) {
    data.machineId = body.machineId;
  }
  if (body.taskId !== undefined) {
    data.taskId = body.taskId;
    const taskLinks = await resolveTaskBillingLinks(auth.companyId, body.taskId);
    data.workOrderId = taskLinks.workOrderId;
    data.customerId = taskLinks.customerId;
  }

  if (body.startTime) data.startTime = new Date(body.startTime);
  if (body.endTime) data.endTime = new Date(body.endTime);

  const nextStart = data.startTime || entry.startTime;
  const nextEnd = data.endTime || entry.endTime;
  if (nextStart && nextEnd && (data.startTime || data.endTime || body.breakMinutes !== undefined)) {
    const breakMinutes = body.breakMinutes ?? entry.breakMinutes ?? 0;
    const durationMinutes = computeDuration(nextStart, nextEnd, breakMinutes);
    data.durationMinutes = durationMinutes;
    const split = splitBillable(durationMinutes, body.billableMinutes ?? entry.billableMinutes ?? durationMinutes);
    data.billableMinutes = split.billableMinutes;
    data.nonBillableMinutes = split.nonBillableMinutes;
  } else if (body.billableMinutes !== undefined && entry.durationMinutes != null) {
    const split = splitBillable(entry.durationMinutes, body.billableMinutes);
    data.billableMinutes = split.billableMinutes;
    data.nonBillableMinutes = split.nonBillableMinutes;
  }

  // Ending a running timer through PATCH must leave the running state, same as stop.
  if (entry.approvalStatus === "running" && nextEnd) {
    data.approvalStatus = "draft";
    data.status = "active";
  }

  const updated = await prisma.$transaction(async (tx) => {
    const editable = { approvalStatus: { in: ["draft", "running", "correction_requested"] } };
    // Prisma updateMany with an empty data object matches no rows. A parts-only
    // patch still has to lock the editable entry before stock is rewritten.
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: editable,
      data: Object.keys(data).length ? data : { updatedAt: new Date() },
    });

    await replaceTimeEntryParts(tx, auth, id, body.parts, body.partsRevision);

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { fields: Object.keys(body) },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return tx.timeEntry.findFirst({
      where: tenantWhere(auth.companyId, { id }),
      include: ENTRY_INCLUDE,
    });
  });

  return enrichSerializedEntry(updated, auth);
};

const financialCorrectionLocked = (entry) =>
  ["exported", "adjusted"].includes(entry.payrollStatus) ||
  ["billed", "partially_billed"].includes(entry.billingStatus);

const adminOverride = async (auth, id, body, req) => {
  assertAdmin(auth);
  const entry = await loadEntry(auth.companyId, id);

  if (
    financialCorrectionLocked(entry) &&
    (body.billableMinutes !== undefined || body.durationMinutes !== undefined || body.breakMinutes !== undefined)
  ) {
    throw new ApiError(409, "Exported or billed time must be corrected with an adjustment");
  }

  const data = {};
  if (body.description !== undefined) data.description = body.description;
  if (body.technicianNotes !== undefined) data.technicianNotes = body.technicianNotes;
  if (body.leaderNotes !== undefined) data.leaderNotes = body.leaderNotes;
  if (body.breakMinutes !== undefined) data.breakMinutes = body.breakMinutes;
  if (body.billableMinutes !== undefined) data.billableMinutes = body.billableMinutes;
  if (body.durationMinutes !== undefined) data.durationMinutes = body.durationMinutes;
  if (body.status !== undefined) {
    const mapped = fieldsFromLegacyStatus(body.status, { endTime: entry.endTime, archivedAt: entry.archivedAt });
    data.status = mapped.status;
    data.approvalStatus = mapped.approvalStatus;
    if (body.status === "invoiced") {
      data.approvalStatus = "approved";
      data.billingStatus = "billed";
      // Payroll stays independent: an invoiced entry can still be payable.
      data.payrollStatus = entry.approvalStatus === "approved" ? entry.payrollStatus : "eligible";
      data.status = entry.payrollStatus === "exported" ? "invoiced" : "invoiced";
    } else if (body.status === "exported_to_payroll") {
      data.approvalStatus = "approved";
      data.payrollStatus = "exported";
      data.billingStatus = entry.approvalStatus === "approved" ? entry.billingStatus : "not_billable";
    } else if (body.status === "approved") {
      const finance = approvedFinance(data.billableMinutes ?? entry.billableMinutes);
      data.payrollStatus = entry.payrollStatus === "exported" ? "exported" : finance.payrollStatus;
      data.billingStatus = ["billed", "partially_billed"].includes(entry.billingStatus)
        ? entry.billingStatus
        : finance.billingStatus;
    } else if (body.status === "archived") {
      data.archivedAt = entry.archivedAt || new Date();
      data.archivedByUserId = auth.userId;
      data.approvalStatus = entry.approvalStatus === "running" ? "draft" : entry.approvalStatus;
      data.payrollStatus = entry.payrollStatus;
      data.billingStatus = entry.billingStatus;
    } else {
      data.payrollStatus = mapped.payrollStatus;
      data.billingStatus = mapped.billingStatus;
      data.archivedAt = mapped.archivedAt;
    }
  }

  if (body.billableMinutes !== undefined && (data.durationMinutes ?? entry.durationMinutes) != null) {
    const duration = data.durationMinutes ?? entry.durationMinutes;
    const split = splitBillable(duration, body.billableMinutes);
    data.billableMinutes = split.billableMinutes;
    data.nonBillableMinutes = split.nonBillableMinutes;
  }

  const updated = await prisma.$transaction(async (tx) => {
    await invoiceService.lockTimeEntryClosure(tx, auth.companyId, id);
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: {},
      data,
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: {
        override: true,
        reason: body.reason,
        fields: Object.keys(data),
        fromStatus: entry.status,
        toStatus: row.status,
      },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return row;
  }, { timeout: 20000 });

  return enrichSerializedEntry(updated, auth);
};

const getApprovalQueue = async (auth) => {
  assertLeader(auth);
  const rows = await prisma.timeEntry.findMany({
    where: tenantWhere(auth.companyId, { approvalStatus: "submitted", archivedAt: null }),
    orderBy: { submittedAt: "asc" },
    include: ENTRY_INCLUDE,
  });
  return enrichSerializedEntries(rows, auth);
};

const getTimeEntry = async (auth, id) => {
  const entry = await loadEntry(auth.companyId, id);
  assertOwnOrLeader(auth, entry);
  return attachInvoiceLinks(enrichSerializedEntry(entry, auth), auth);
};

const historyWhere = (auth, extra, includeArchived) => {
  const scope = canReadAllTimeEntries(auth) ? {} : { userId: auth.userId };
  const archivedFilter = includeArchived ? {} : { archivedAt: null, status: { not: "archived" } };
  return tenantWhere(auth.companyId, {
    ...extra,
    ...archivedFilter,
    ...scope,
  });
};

const listHistoryForMachine = async (auth, machineId, { includeArchived = false }) => {
  const machine = await prisma.machine.findFirst({
    where: tenantWhere(auth.companyId, { id: machineId }),
    select: { id: true },
  });
  if (!machine) throw new ApiError(404, "Machine not found");

  const rows = await prisma.timeEntry.findMany({
    where: historyWhere(auth, { machineId }, includeArchived),
    orderBy: { startTime: "desc" },
    include: ENTRY_INCLUDE,
  });
  return enrichSerializedEntries(rows, auth);
};

const listHistoryForTask = async (auth, taskId, { includeArchived = false }) => {
  const task = await prisma.task.findFirst({
    where: tenantWhere(auth.companyId, { id: taskId }),
    select: { id: true },
  });
  if (!task) throw new ApiError(404, "Task not found");

  const rows = await prisma.timeEntry.findMany({
    where: historyWhere(auth, { taskId }, includeArchived),
    orderBy: { startTime: "desc" },
    include: ENTRY_INCLUDE,
  });
  return enrichSerializedEntries(rows, auth);
};

const statusFilterWhere = (status) => {
  if (!status) return {};
  if (status === "active") {
    return { OR: [{ approvalStatus: "running" }, { approvalStatus: "running", endTime: null }] };
  }
  if (status === "submitted" || status === "completed") {
    return {
      OR: [{ approvalStatus: "submitted" }, { status: "submitted" }],
    };
  }
  if (status === "draft") {
    return {
      OR: [
        { approvalStatus: { in: ["draft", "correction_requested"] }, endTime: { not: null } },
        { status: "active", endTime: { not: null }, submittedAt: null },
      ],
    };
  }
  if (status === "approved") {
    return { approvalStatus: "approved" };
  }
  if (status === "rejected") {
    return { approvalStatus: "rejected" };
  }
  return {};
};

const listTimeEntries = async (auth, query) => {
  const scope = canReadAllTimeEntries(auth) ? {} : { userId: auth.userId };
  if (query.userId) {
    if (!canReadAllTimeEntries(auth) && query.userId !== auth.userId) {
      throw new ApiError(403, "Not allowed to filter by another user");
    }
    scope.userId = query.userId;
  }

  const extra = {
    ...scope,
    ...(query.machineId ? { machineId: query.machineId } : {}),
    ...(query.taskId ? { taskId: query.taskId } : {}),
    ...statusFilterWhere(query.status),
  };

  const timeRange = {};
  if (query.from) timeRange.gte = new Date(query.from);
  if (query.to) timeRange.lte = new Date(query.to);
  if (Object.keys(timeRange).length) extra.startTime = timeRange;

  let archivedFilter = historyWhere(auth, extra, query.includeArchived);
  if (query.archivedOnly) {
    archivedFilter = tenantWhere(auth.companyId, {
      ...extra,
      ...scope,
      archivedAt: { not: null },
    });
  }

  const rows = await prisma.timeEntry.findMany({
    where: archivedFilter,
    orderBy: { startTime: "desc" },
    include: ENTRY_INCLUDE,
  });
  return enrichSerializedEntriesWithInvoices(rows, auth);
};

const createManualTimeEntry = async (auth, body, req) => {
  assertTechnician(auth);

  const machineId = await resolveMachineFromTask(auth.companyId, body.taskId, body.machineId);
  if (!machineId && !body.taskId) {
    throw new ApiError(400, "machineId or taskId is required");
  }

  if (body.machineId) {
    const machine = await prisma.machine.findFirst({
      where: tenantWhere(auth.companyId, { id: body.machineId }),
      select: { id: true },
    });
    if (!machine) throw new ApiError(404, "Machine not found");
  }

  const taskLinks = await resolveTaskBillingLinks(auth.companyId, body.taskId);
  const customerId = body.customerId || taskLinks.customerId || null;

  if (customerId) {
    const customer = await prisma.customer.findFirst({
      where: tenantWhere(auth.companyId, { id: customerId }),
      select: { id: true },
    });
    if (!customer) throw new ApiError(404, "Customer not found");
  }

  if (body.offerId) {
    const offer = await prisma.offer.findFirst({
      where: tenantWhere(auth.companyId, { id: body.offerId }),
      select: { id: true },
    });
    if (!offer) throw new ApiError(404, "Offer not found");
  }

  const startTime = new Date(body.startTime);
  const endTime = new Date(body.endTime);
  const breakMinutes = body.breakMinutes ?? 0;
  const durationMinutes = computeDuration(startTime, endTime, breakMinutes);
  const billableInput =
    body.billableMinutes !== undefined && body.billableMinutes !== null
      ? body.billableMinutes
      : body.nonBillableMinutes != null
        ? durationMinutes - body.nonBillableMinutes
        : durationMinutes;
  const { billableMinutes, nonBillableMinutes } = splitBillable(durationMinutes, billableInput);

  const entry = await prisma.$transaction(async (tx) => {
    const created = await tx.timeEntry.create({
      data: {
        companyId: auth.companyId,
        userId: auth.userId,
        machineId,
        taskId: body.taskId || null,
        customerId,
        workOrderId: taskLinks.workOrderId,
        offerId: body.offerId || null,
        equipmentType: body.equipmentType || null,
        description: body.description || "",
        technicianNotes: body.technicianNotes || null,
        startTime,
        endTime,
        durationMinutes,
        breakMinutes,
        billableMinutes,
        nonBillableMinutes,
        status: "active",
        approvalStatus: "draft",
        payrollStatus: "not_eligible",
        billingStatus: "not_billable",
        source: "manual",
      },
      include: ENTRY_INCLUDE,
    });

    await replaceTimeEntryParts(tx, auth, created.id, body.parts);

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "create",
      entityType: "time_entry",
      entityId: created.id,
      machineId: created.machineId,
      taskId: created.taskId,
      details: { status: "active", approvalStatus: "draft", source: "manual" },
      ...auditCtx(req),
    });

  const withParts = await tx.timeEntry.findFirst({
      where: tenantWhere(auth.companyId, { id: created.id }),
      include: ENTRY_INCLUDE,
    });
    return withParts;
  });

  if (body.submit) {
    return submitTimeEntry(auth, entry.id, req);
  }

  return enrichSerializedEntry(entry, auth);
};

const batchApproveTimeEntries = async (auth, body, req) => {
  assertLeader(auth);
  const approved = [];
  const errors = [];
  for (const id of body.ids) {
    try {
      const row = await approveTimeEntry(auth, id, { leaderNotes: body.leaderNotes }, req);
      approved.push(row);
    } catch (err) {
      errors.push({
        id,
        message: err instanceof ApiError ? err.message : "Approve failed",
        status: err instanceof ApiError ? err.statusCode : 500,
      });
    }
  }
  if (!approved.length && errors.length) {
    throw new ApiError(409, "No time entries were approved", { errors });
  }
  return { approved, errors };
};

const archiveTimeEntry = async (auth, id, req) => {
  assertLeader(auth);
  const entry = await loadEntry(auth.companyId, id);
  if (entry.archivedAt) throw new ApiError(409, "Time entry is already archived");
  if (!["approved", "rejected"].includes(entry.approvalStatus)) {
    throw new ApiError(409, "Only approved or rejected entries can be archived");
  }

  const updated = await prisma.$transaction(async (tx) => {
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { archivedAt: null, approvalStatus: { in: ["approved", "rejected"] } },
      data: {
        archivedAt: new Date(),
        archivedByUserId: auth.userId,
        status: "archived",
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "archive",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { from: entry.approvalStatus, to: "archived" },
      ...auditCtx(req),
    });

    return row;
  });

  return enrichSerializedEntry(updated, auth);
};

const unarchiveTimeEntry = async (auth, id, req) => {
  assertLeader(auth);
  const entry = await loadEntry(auth.companyId, id);
  if (!entry.archivedAt) throw new ApiError(409, "Time entry is not archived");

  const legacyStatus = computeLegacyStatus({
    ...entry,
    archivedAt: null,
    status: entry.approvalStatus,
  });

  const updated = await prisma.$transaction(async (tx) => {
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { archivedAt: { not: null } },
      data: {
        archivedAt: null,
        archivedByUserId: null,
        status: legacyStatus,
      },
    });

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "status_change",
      entityType: "time_entry",
      entityId: id,
      machineId: row.machineId,
      taskId: row.taskId,
      details: { action: "unarchive", from: "archived", to: legacyStatus },
      ...auditCtx(req),
    });

    return row;
  });

  return enrichSerializedEntry(updated, auth);
};

const deleteTimeEntry = async (auth, id, req) => {
  const entry = await loadEntry(auth.companyId, id);
  if (entry.userId !== auth.userId && !isAdmin(auth)) {
    throw new ApiError(403, "Not your time entry");
  }
  if (!technicianCanEdit(entry) && !isAdmin(auth)) {
    throw new ApiError(409, "Cannot delete this time entry");
  }

  await prisma.$transaction(async (tx) => {
    await invoiceService.lockTimeEntryClosure(tx, auth.companyId, id);
    const result = await tx.timeEntry.updateMany({
      where: tenantWhere(auth.companyId, {
        id,
        approvalStatus: { in: ["draft", "running", "correction_requested"] },
      }),
      data: { deletedAt: new Date() },
    });
    if (result.count !== 1 && !isAdmin(auth)) {
      throw new ApiError(409, "Time entry was changed by another request");
    }
    if (result.count !== 1 && isAdmin(auth)) {
      await tx.timeEntry.updateMany({
        where: tenantWhere(auth.companyId, { id }),
        data: { deletedAt: new Date() },
      });
    }

    const beforeParts = await loadActiveParts(tx, auth.companyId, id);
    await tx.timeEntryPart.updateMany({
      where: tenantWhere(auth.companyId, { timeEntryId: id }),
      data: { deletedAt: new Date() },
    });
    await applyTimeEntryPartDelta(tx, auth, id, beforeParts, []);

    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "delete",
      entityType: "time_entry",
      entityId: id,
      machineId: entry.machineId,
      taskId: entry.taskId,
      details: { soft: true },
      ...auditCtx(req),
    });
  }, { timeout: 20000 });

  return { id, deleted: true };
};

module.exports = {
  startTimer,
  getActiveTimer,
  stopTimer,
  submitTimeEntry,
  approveTimeEntry,
  rejectTimeEntry,
  requestCorrection,
  patchTimeEntry,
  adminOverride,
  getApprovalQueue,
  getTimeEntry,
  listHistoryForMachine,
  listHistoryForTask,
  listTimeEntries,
  createManualTimeEntry,
  batchApproveTimeEntries,
  archiveTimeEntry,
  unarchiveTimeEntry,
  deleteTimeEntry,
};
