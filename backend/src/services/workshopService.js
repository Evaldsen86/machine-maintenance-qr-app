const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { isLeader, isTechnician } = require("../utils/timeEntryRoles");
const {
  toDbStatus,
  serializeCustomer,
  serializeProject,
  serializeWorkOrder,
  serializeTask,
  taskInclude,
} = require("../utils/taskSerialize");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const canReadWorkshop = (auth) => Boolean(auth?.companyId);
const canManageWorkshop = (auth) => isLeader(auth);
const canWriteTasks = (auth) => isLeader(auth) || isTechnician(auth);

const requireRead = (auth) => {
  if (!canReadWorkshop(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireManage = (auth) => {
  if (!canManageWorkshop(auth)) throw new ApiError(403, "Insufficient permission");
};
const requireTaskWrite = (auth) => {
  if (!canWriteTasks(auth)) throw new ApiError(403, "Insufficient permission");
};

const blankToNull = (value) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = String(value).trim();
  return text ? text : null;
};

const parseDate = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError(400, "Invalid date");
  return date;
};

const numberTaken = async (tx, companyId, scope, number) => {
  if (scope === "project") {
    return Boolean(await tx.project.findFirst({ where: { companyId, number }, select: { id: true } }));
  }
  return Boolean(await tx.workOrder.findFirst({ where: { companyId, number }, select: { id: true } }));
};

const nextNumber = async (tx, companyId, scope, prefix) => {
  await tx.$executeRaw`
    INSERT INTO number_sequences (id, company_id, scope, prefix, next_value, padding, created_at, updated_at)
    VALUES (gen_random_uuid(), ${companyId}::uuid, ${scope}, ${prefix}, 1, 4, NOW(), NOW())
    ON CONFLICT (company_id, scope) DO NOTHING
  `;
  const rows = await tx.$queryRaw`
    SELECT id, prefix, next_value, padding
    FROM number_sequences
    WHERE company_id = ${companyId}::uuid AND scope = ${scope}
    FOR UPDATE
  `;
  const row = rows[0];
  let nextValue = Number(row.next_value);
  const padding = Number(row.padding) || 4;
  const sequencePrefix = row.prefix || prefix;
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const number = `${sequencePrefix}${String(nextValue).padStart(padding, "0")}`;
    nextValue += 1;
    if (!(await numberTaken(tx, companyId, scope, number))) {
      await tx.numberSequence.update({
        where: { id: row.id },
        data: { nextValue },
      });
      return number;
    }
  }
  throw new ApiError(409, "Could not allocate a unique number");
};

const loadCustomer = (companyId, id, tx = prisma) =>
  tx.customer.findFirst({ where: { id, companyId, deletedAt: null } });

const loadUser = (companyId, id, tx = prisma) =>
  tx.user.findFirst({ where: { id, companyId, deletedAt: null, status: "active" } });

const loadMachine = (companyId, id, tx = prisma) =>
  tx.machine.findFirst({ where: { id, companyId, deletedAt: null } });

const loadOffer = (companyId, id, tx = prisma) =>
  tx.offer.findFirst({ where: { id, companyId, deletedAt: null } });

const loadProject = (companyId, id, tx = prisma) =>
  tx.project.findFirst({
    where: { id, companyId, deletedAt: null },
    include: { customer: true, manager: true },
  });

const workOrderInclude = {
  customer: true,
  project: true,
  responsible: true,
  tasks: { where: { deletedAt: null }, include: taskInclude, orderBy: { createdAt: "desc" } },
};

const loadWorkOrder = (companyId, id, tx = prisma) =>
  tx.workOrder.findFirst({
    where: { id, companyId, deletedAt: null },
    include: workOrderInclude,
  });

const loadTask = (companyId, id, tx = prisma) =>
  tx.task.findFirst({
    where: { id, companyId, deletedAt: null },
    include: taskInclude,
  });

const assertBillableCustomer = (billingMode, customerId) => {
  if (billingMode !== "non_billable" && !customerId) {
    throw new ApiError(400, "A billable work order requires a customer");
  }
};

const resolveTaskCustomer = async (tx, auth, body) => {
  const requestedName = body.customerName !== undefined ? String(body.customerName || "").trim() : "";
  if (body.customerId) {
    const customer = await loadCustomer(auth.companyId, body.customerId, tx);
    if (!customer) throw new ApiError(404, "Customer not found");
    if (requestedName && requestedName.toLowerCase() !== String(customer.name || "").trim().toLowerCase()) {
      return findOrCreateCustomer(tx, auth, requestedName);
    }
    return customer;
  }
  if (requestedName) return findOrCreateCustomer(tx, auth, requestedName);
  return null;
};

const findOrCreateCustomer = async (tx, auth, name) => {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  const existing = await tx.customer.findFirst({
    where: { companyId: auth.companyId, deletedAt: null, name: { equals: trimmed, mode: "insensitive" } },
  });
  if (existing) return existing;
  return tx.customer.create({
    data: { companyId: auth.companyId, name: trimmed },
  });
};

const replaceAssignees = async (tx, { companyId, taskId, assignedToIds, actorUserId }) => {
  if (!assignedToIds) return;
  const unique = [...new Set(assignedToIds.filter((id) => UUID.test(id)))];
  if (!unique.length && assignedToIds.some((id) => id && !UUID.test(id))) return;
  if (unique.length) {
    const users = await tx.user.findMany({
      where: { companyId, id: { in: unique }, deletedAt: null },
      select: { id: true },
    });
    if (users.length !== unique.length) throw new ApiError(404, "Assignee not found");
  }
  await tx.taskAssignee.deleteMany({ where: { companyId, taskId } });
  if (!unique.length) return;
  await tx.taskAssignee.createMany({
    data: unique.map((userId) => ({ companyId, taskId, userId, assignedBy: actorUserId || null })),
  });
};

const metadataFromTaskBody = (body, existing = {}) => {
  const metadata = { ...asMeta(existing) };
  for (const key of ["equipmentType", "customerName", "customerId", "hourlyRate", "offerId", "approvedBy", "approvedAt", "invoiceId", "assignedTo"]) {
    if (body[key] !== undefined) metadata[key] = body[key];
  }
  if (body.assignedToIds !== undefined) metadata.assignedToIds = body.assignedToIds;
  if (body.assignedToIds !== undefined && body.assignedToIds.length === 0) {
    metadata.assignedTo = null;
    metadata.assignedToIds = [];
  }
  if (body.assignedTo === null || body.assignedTo === "") {
    metadata.assignedTo = null;
    if (body.assignedToIds === undefined) metadata.assignedToIds = [];
  }
  return metadata;
};

const assertTaskMatchesWorkOrder = (workOrder, machineId) => {
  if (workOrder.machineId && machineId !== workOrder.machineId) {
    throw new ApiError(400, "Task belongs to a different machine");
  }
};

const asMeta = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

const listCustomers = async (auth, query = {}) => {
  requireRead(auth);
  const where = { companyId: auth.companyId, deletedAt: null };
  if (query.q) where.name = { contains: query.q, mode: "insensitive" };
  const rows = await prisma.customer.findMany({ where, orderBy: { name: "asc" } });
  return rows.map(serializeCustomer);
};

const getCustomer = async (auth, id) => {
  requireRead(auth);
  const row = await loadCustomer(auth.companyId, id);
  if (!row) throw new ApiError(404, "Customer not found");
  return serializeCustomer(row);
};

const createCustomer = async (auth, body, req) => {
  requireManage(auth);
  const created = await prisma.customer.create({
    data: {
      companyId: auth.companyId,
      name: body.name.trim(),
      email: blankToNull(body.email),
      phone: blankToNull(body.phone),
      externalRef: blankToNull(body.externalRef),
      registrationNo: blankToNull(body.registrationNo),
      addressLine1: blankToNull(body.addressLine1),
      addressLine2: blankToNull(body.addressLine2),
      city: blankToNull(body.city),
      postalCode: blankToNull(body.postalCode),
      country: blankToNull(body.country),
      status: body.status || "active",
    },
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "create",
    entityType: "customer",
    entityId: created.id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeCustomer(created);
};

const updateCustomer = async (auth, id, body, req) => {
  requireManage(auth);
  const existing = await loadCustomer(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Customer not found");
  const data = {};
  if (body.name !== undefined) data.name = body.name.trim();
  for (const key of ["email", "phone", "externalRef", "registrationNo", "addressLine1", "addressLine2", "city", "postalCode", "country"]) {
    if (body[key] !== undefined) data[key] = blankToNull(body[key]);
  }
  if (body.status !== undefined) data.status = body.status;
  const updated = await prisma.customer.update({ where: { id }, data });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "update",
    entityType: "customer",
    entityId: id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeCustomer(updated);
};

const deleteCustomer = async (auth, id, req) => {
  requireManage(auth);
  const existing = await loadCustomer(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Customer not found");
  const linked = await prisma.workOrder.findFirst({
    where: { companyId: auth.companyId, customerId: id, deletedAt: null },
    select: { id: true },
  });
  const project = await prisma.project.findFirst({
    where: { companyId: auth.companyId, customerId: id, deletedAt: null },
    select: { id: true },
  });
  if (linked || project) throw new ApiError(409, "Customer is linked to a project or work order");
  await prisma.customer.update({ where: { id }, data: { deletedAt: new Date(), status: "inactive" } });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "delete",
    entityType: "customer",
    entityId: id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
};

const listProjects = async (auth) => {
  requireRead(auth);
  const rows = await prisma.project.findMany({
    where: { companyId: auth.companyId, deletedAt: null },
    include: { customer: true, manager: true },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(serializeProject);
};

const getProject = async (auth, id) => {
  requireRead(auth);
  const row = await loadProject(auth.companyId, id);
  if (!row) throw new ApiError(404, "Project not found");
  return serializeProject(row);
};

const createProject = async (auth, body, req) => {
  requireManage(auth);
  const customer = await loadCustomer(auth.companyId, body.customerId);
  if (!customer) throw new ApiError(404, "Customer not found");
  const managerUserId = body.managerUserId || auth.userId;
  const manager = await loadUser(auth.companyId, managerUserId);
  if (!manager) throw new ApiError(404, "Manager not found");
  if (body.offerId) {
    const offer = await loadOffer(auth.companyId, body.offerId);
    if (!offer) throw new ApiError(404, "Offer not found");
  }
  const created = await prisma.$transaction(async (tx) => {
    const number = body.number?.trim() || (await nextNumber(tx, auth.companyId, "project", "P-"));
    try {
      return await tx.project.create({
        data: {
          companyId: auth.companyId,
          number,
          name: body.name.trim(),
          customerId: customer.id,
          managerUserId,
          offerId: body.offerId || null,
          status: body.status || "open",
          completedAt: body.status === "completed" ? new Date() : null,
        },
        include: { customer: true, manager: true },
      });
    } catch (err) {
      if (err.code === "P2002") throw new ApiError(409, "Project number already exists");
      throw err;
    }
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "create",
    entityType: "project",
    entityId: created.id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeProject(created);
};

const updateProject = async (auth, id, body, req) => {
  requireManage(auth);
  const existing = await loadProject(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Project not found");
  if (body.customerId) {
    const customer = await loadCustomer(auth.companyId, body.customerId);
    if (!customer) throw new ApiError(404, "Customer not found");
  }
  if (body.managerUserId) {
    const manager = await loadUser(auth.companyId, body.managerUserId);
    if (!manager) throw new ApiError(404, "Manager not found");
  }
  if (body.offerId) {
    const offer = await loadOffer(auth.companyId, body.offerId);
    if (!offer) throw new ApiError(404, "Offer not found");
  }
  const data = {};
  if (body.name !== undefined) data.name = body.name.trim();
  if (body.number !== undefined) data.number = body.number.trim();
  if (body.customerId !== undefined) data.customerId = body.customerId;
  if (body.managerUserId !== undefined) data.managerUserId = body.managerUserId;
  if (body.offerId !== undefined) data.offerId = body.offerId;
  if (body.status !== undefined) {
    data.status = body.status;
    data.completedAt = body.status === "completed" ? existing.completedAt || new Date() : null;
  }
  try {
    const updated = await prisma.project.update({
      where: { id },
      data,
      include: { customer: true, manager: true },
    });
    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "project",
      entityId: id,
      ipAddress: req?.ip,
      userAgent: req?.headers?.["user-agent"],
    });
    return serializeProject(updated);
  } catch (err) {
    if (err.code === "P2002") throw new ApiError(409, "Project number already exists");
    throw err;
  }
};

const deleteProject = async (auth, id, req) => {
  requireManage(auth);
  const existing = await loadProject(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Project not found");
  await prisma.project.update({ where: { id }, data: { deletedAt: new Date() } });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "delete",
    entityType: "project",
    entityId: id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
};

const listWorkOrders = async (auth) => {
  requireRead(auth);
  const rows = await prisma.workOrder.findMany({
    where: { companyId: auth.companyId, deletedAt: null },
    include: workOrderInclude,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(serializeWorkOrder);
};

const getWorkOrder = async (auth, id) => {
  requireRead(auth);
  const row = await loadWorkOrder(auth.companyId, id);
  if (!row) throw new ApiError(404, "Work order not found");
  return serializeWorkOrder(row);
};

const resolveWorkOrderLinks = async (auth, body, existing = {}) => {
  const billingMode = body.billingMode || existing.billingMode || "time_and_material";
  let customerId = body.customerId !== undefined ? body.customerId : existing.customerId;
  const projectId = body.projectId !== undefined ? body.projectId : existing.projectId;
  const machineId = body.machineId !== undefined ? body.machineId : existing.machineId;
  const offerId = body.offerId !== undefined ? body.offerId : existing.offerId;
  const responsibleUserId = body.responsibleUserId || existing.responsibleUserId || auth.userId;

  if (projectId) {
    const project = await loadProject(auth.companyId, projectId);
    if (!project) throw new ApiError(404, "Project not found");
    if (!customerId) customerId = project.customerId;
  }
  if (customerId) {
    const customer = await loadCustomer(auth.companyId, customerId);
    if (!customer) throw new ApiError(404, "Customer not found");
  }
  if (machineId) {
    const machine = await loadMachine(auth.companyId, machineId);
    if (!machine) throw new ApiError(404, "Machine not found");
  }
  if (offerId) {
    const offer = await loadOffer(auth.companyId, offerId);
    if (!offer) throw new ApiError(404, "Offer not found");
  }
  const responsible = await loadUser(auth.companyId, responsibleUserId);
  if (!responsible) throw new ApiError(404, "Responsible manager not found");
  assertBillableCustomer(billingMode, customerId);
  return { billingMode, customerId: customerId || null, projectId: projectId || null, machineId: machineId || null, offerId: offerId || null, responsibleUserId };
};

const createWorkOrder = async (auth, body, req) => {
  requireManage(auth);
  const links = await resolveWorkOrderLinks(auth, body);
  const created = await prisma.$transaction(async (tx) => {
    const number = body.number?.trim() || (await nextNumber(tx, auth.companyId, "work_order", "WO-"));
    const status = body.status || "open";
    try {
      return await tx.workOrder.create({
        data: {
          companyId: auth.companyId,
          number,
          title: body.title.trim(),
          ...links,
          status,
          completedAt: status === "completed" ? new Date() : null,
        },
        include: workOrderInclude,
      });
    } catch (err) {
      if (err.code === "P2002") throw new ApiError(409, "Work order number already exists");
      throw err;
    }
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "create",
    entityType: "work_order",
    entityId: created.id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeWorkOrder(created);
};

const updateWorkOrder = async (auth, id, body, req) => {
  requireManage(auth);
  const existing = await loadWorkOrder(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Work order not found");
  const links = await resolveWorkOrderLinks(auth, body, existing);
  const status = body.status || existing.status;
  const data = {
    ...links,
    status,
    completedAt: status === "completed" ? existing.completedAt || new Date() : body.status ? null : existing.completedAt,
  };
  if (body.title !== undefined) data.title = body.title.trim();
  if (body.number !== undefined) data.number = body.number.trim();
  try {
    const updated = await prisma.workOrder.update({
      where: { id },
      data,
      include: workOrderInclude,
    });
    await recordAuditLog({
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: body.status === "completed" ? "status_change" : "update",
      entityType: "work_order",
      entityId: id,
      ipAddress: req?.ip,
      userAgent: req?.headers?.["user-agent"],
    });
    return serializeWorkOrder(updated);
  } catch (err) {
    if (err.code === "P2002") throw new ApiError(409, "Work order number already exists");
    throw err;
  }
};

const deleteWorkOrder = async (auth, id, req) => {
  requireManage(auth);
  const existing = await loadWorkOrder(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Work order not found");
  await prisma.$transaction([
    prisma.task.updateMany({ where: { companyId: auth.companyId, workOrderId: id }, data: { workOrderId: null } }),
    prisma.workOrder.update({ where: { id }, data: { deletedAt: new Date() } }),
  ]);
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "delete",
    entityType: "work_order",
    entityId: id,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
};

const attachTaskToWorkOrder = async (auth, workOrderId, taskId, req) => {
  requireTaskWrite(auth);
  const workOrder = await loadWorkOrder(auth.companyId, workOrderId);
  if (!workOrder) throw new ApiError(404, "Work order not found");
  const task = await loadTask(auth.companyId, taskId);
  if (!task) throw new ApiError(404, "Task not found");
  if (workOrder.machineId && task.machineId !== workOrder.machineId) {
    throw new ApiError(400, "Task belongs to a different machine");
  }
  const updated = await prisma.task.update({
    where: { id: taskId },
    data: { workOrderId },
    include: taskInclude,
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "assign",
    entityType: "task",
    entityId: taskId,
    taskId,
    machineId: task.machineId,
    details: { workOrderId },
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeTask(updated);
};

const listTasks = async (auth, query = {}) => {
  requireRead(auth);
  const where = { companyId: auth.companyId, deletedAt: null };
  if (query.machineId) where.machineId = query.machineId;
  if (query.workOrderId) where.workOrderId = query.workOrderId;
  const rows = await prisma.task.findMany({
    where,
    include: taskInclude,
    orderBy: { createdAt: "desc" },
  });
  return rows.map(serializeTask);
};

const getTask = async (auth, id) => {
  requireRead(auth);
  const row = await loadTask(auth.companyId, id);
  if (!row) throw new ApiError(404, "Task not found");
  return serializeTask(row);
};

const createTask = async (auth, body, req) => {
  requireTaskWrite(auth);
  const machine = await loadMachine(auth.companyId, body.machineId);
  if (!machine) throw new ApiError(404, "Machine not found");
  if (body.workOrderId) {
    const workOrder = await loadWorkOrder(auth.companyId, body.workOrderId);
    if (!workOrder) throw new ApiError(404, "Work order not found");
    assertTaskMatchesWorkOrder(workOrder, machine.id);
  }
  const created = await prisma.$transaction(async (tx) => {
    const customer = await resolveTaskCustomer(tx, auth, body);
    const status = toDbStatus(body.status || "pending");
    const task = await tx.task.create({
      data: {
        companyId: auth.companyId,
        machineId: machine.id,
        workOrderId: body.workOrderId || null,
        createdByUserId: auth.userId,
        title: body.title.trim(),
        description: body.description || null,
        status,
        priority: body.priority || "medium",
        dueDate: parseDate(body.dueDate) ?? null,
        estimatedHours: body.estimatedHours ?? null,
        startedAt: status === "in_progress" ? new Date() : null,
        completedAt: ["completed", "approved", "invoiced"].includes(status) ? new Date() : null,
        metadata: metadataFromTaskBody({
          ...body,
          customerId: customer?.id || body.customerId,
          customerName: customer?.name || body.customerName,
        }),
      },
    });
    const assignedToIds = body.assignedToIds || (body.assignedTo && UUID.test(body.assignedTo) ? [body.assignedTo] : []);
    await replaceAssignees(tx, {
      companyId: auth.companyId,
      taskId: task.id,
      assignedToIds,
      actorUserId: auth.userId,
    });
    return loadTask(auth.companyId, task.id, tx);
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "create",
    entityType: "task",
    entityId: created.id,
    taskId: created.id,
    machineId: created.machineId,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeTask(created);
};

const updateTask = async (auth, id, body, req) => {
  requireTaskWrite(auth);
  const existing = await loadTask(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Task not found");
  if (body.machineId && body.machineId !== existing.machineId) {
    const machine = await loadMachine(auth.companyId, body.machineId);
    if (!machine) throw new ApiError(404, "Machine not found");
  }
  const nextMachineId = body.machineId || existing.machineId;
  const nextWorkOrderId = body.workOrderId !== undefined ? body.workOrderId : existing.workOrderId;
  const machineChanging = Boolean(body.machineId && body.machineId !== existing.machineId);
  const workOrderChanging = body.workOrderId !== undefined && body.workOrderId !== existing.workOrderId;
  if ((machineChanging || workOrderChanging) && nextWorkOrderId) {
    const workOrder = await loadWorkOrder(auth.companyId, nextWorkOrderId);
    if (!workOrder) throw new ApiError(404, "Work order not found");
    assertTaskMatchesWorkOrder(workOrder, nextMachineId);
  } else if (body.workOrderId) {
    const workOrder = await loadWorkOrder(auth.companyId, body.workOrderId);
    if (!workOrder) throw new ApiError(404, "Work order not found");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const customer = body.customerId !== undefined || body.customerName !== undefined
      ? await resolveTaskCustomer(tx, auth, body)
      : null;
    const status = body.status ? toDbStatus(body.status) : existing.status;
    const data = {
      metadata: metadataFromTaskBody(
        {
          ...body,
          customerId: customer ? customer.id : body.customerId === null ? null : body.customerId,
          customerName: customer ? customer.name : body.customerName,
        },
        existing.metadata
      ),
    };
    if (body.machineId) data.machineId = body.machineId;
    if (body.workOrderId !== undefined) data.workOrderId = body.workOrderId;
    if (body.title !== undefined) data.title = body.title.trim();
    if (body.description !== undefined) data.description = body.description;
    if (body.priority !== undefined) data.priority = body.priority;
    if (body.dueDate !== undefined) data.dueDate = parseDate(body.dueDate);
    if (body.estimatedHours !== undefined) data.estimatedHours = body.estimatedHours;
    if (body.status !== undefined) {
      data.status = status;
      if (status === "in_progress" && !existing.startedAt) data.startedAt = new Date();
      if (["completed", "approved", "invoiced"].includes(status)) data.completedAt = existing.completedAt || new Date();
      if (!["completed", "approved", "invoiced"].includes(status)) data.completedAt = null;
    }
    await tx.task.update({ where: { id }, data });
    const clearingAssignees = body.assignedToIds !== undefined
      ? body.assignedToIds.length === 0
      : body.assignedTo === null || body.assignedTo === "";
    const assigningUuid = body.assignedTo !== undefined && UUID.test(body.assignedTo || "");
    if (body.assignedToIds !== undefined || clearingAssignees || assigningUuid) {
      const assignedToIds = body.assignedToIds !== undefined
        ? body.assignedToIds
        : (assigningUuid ? [body.assignedTo] : []);
      await replaceAssignees(tx, {
        companyId: auth.companyId,
        taskId: id,
        assignedToIds,
        actorUserId: auth.userId,
      });
    }
    return loadTask(auth.companyId, id, tx);
  });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: body.status ? "status_change" : "update",
    entityType: "task",
    entityId: id,
    taskId: id,
    machineId: updated.machineId,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
  return serializeTask(updated);
};

const deleteTask = async (auth, id, req) => {
  requireTaskWrite(auth);
  const existing = await loadTask(auth.companyId, id);
  if (!existing) throw new ApiError(404, "Task not found");
  await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
  await recordAuditLog({
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action: "delete",
    entityType: "task",
    entityId: id,
    taskId: id,
    machineId: existing.machineId,
    ipAddress: req?.ip,
    userAgent: req?.headers?.["user-agent"],
  });
};

module.exports = {
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  listProjects,
  getProject,
  createProject,
  updateProject,
  deleteProject,
  listWorkOrders,
  getWorkOrder,
  createWorkOrder,
  updateWorkOrder,
  deleteWorkOrder,
  attachTaskToWorkOrder,
  listTasks,
  getTask,
  createTask,
  updateTask,
  deleteTask,
};
