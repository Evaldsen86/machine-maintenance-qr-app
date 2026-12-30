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
} = require("../utils/timeEntryStatus");

const tenantWhere = (companyId, extra = {}) => ({
  companyId,
  deletedAt: null,
  ...extra,
});

const ENTRY_INCLUDE = {
  user: { select: { id: true, fullName: true, email: true } },
  machine: { select: { id: true, name: true } },
  task: { select: { id: true, title: true } },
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

const auditCtx = (req) => ({
  ipAddress: req.ip,
  userAgent: req.get("user-agent"),
});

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

  if (body.machineId) {
    const machine = await prisma.machine.findFirst({
      where: tenantWhere(auth.companyId, { id: body.machineId }),
      select: { id: true },
    });
    if (!machine) throw new ApiError(404, "Machine not found");
  }

  if (body.customerId) {
    const customer = await prisma.customer.findFirst({
      where: tenantWhere(auth.companyId, { id: body.customerId }),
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
          customerId: body.customerId || null,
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

    return serializeTimeEntry(entry);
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
  if (running) return serializeTimeEntry(running);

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
  return serializeTimeEntry(stopped);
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

    await resolveForEntry(tx, row);

    return row;
  });

  return serializeTimeEntry(updated);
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

  return serializeTimeEntry(updated);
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
        hourlyRateInternal: entry.hourlyRateInternal ?? 0,
        hourlyRateCustomer: entry.hourlyRateCustomer ?? null,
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

  return serializeTimeEntry(updated);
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

  return serializeTimeEntry(updated);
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

  return serializeTimeEntry(updated);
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
  if (body.taskId !== undefined) data.taskId = body.taskId;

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
    const row = await conditionalUpdate(tx, {
      id,
      companyId: auth.companyId,
      where: { approvalStatus: { in: ["draft", "running", "correction_requested"] } },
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
      details: { fields: Object.keys(body) },
      ...auditCtx(req),
    });

    await resolveForEntry(tx, row);

    return row;
  });

  return serializeTimeEntry(updated);
};

const adminOverride = async (auth, id, body, req) => {
  assertAdmin(auth);
  const entry = await loadEntry(auth.companyId, id);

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
  });

  return serializeTimeEntry(updated);
};

const getApprovalQueue = async (auth) => {
  assertLeader(auth);
  const rows = await prisma.timeEntry.findMany({
    where: tenantWhere(auth.companyId, { approvalStatus: "submitted", archivedAt: null }),
    orderBy: { submittedAt: "asc" },
    include: ENTRY_INCLUDE,
  });
  return serializeTimeEntries(rows);
};

const getTimeEntry = async (auth, id) => {
  const entry = await loadEntry(auth.companyId, id);
  assertOwnOrLeader(auth, entry);
  return serializeTimeEntry(entry);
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
  return serializeTimeEntries(rows);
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
  return serializeTimeEntries(rows);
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
};
