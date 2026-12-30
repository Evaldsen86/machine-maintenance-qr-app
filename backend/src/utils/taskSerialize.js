const UI_STATUS = {
  awaiting_parts: "awaiting-parts",
  ready_for_repair: "ready-for-repair",
  in_progress: "in-progress",
};

const DB_STATUS = {
  "awaiting-parts": "awaiting_parts",
  "ready-for-repair": "ready_for_repair",
  "in-progress": "in_progress",
};

const toUiStatus = (status) => UI_STATUS[status] || status;
const toDbStatus = (status) => DB_STATUS[status] || status;

const asObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

const serializeTask = (task) => {
  const metadata = asObject(task.metadata);
  const assigneeIds = (task.assignees || []).map((row) => row.userId);
  const customerName = metadata.customerName || task.workOrder?.customer?.name || null;
  return {
    id: task.id,
    companyId: task.companyId,
    machineId: task.machineId,
    workOrderId: task.workOrderId || null,
    workOrderNumber: task.workOrder?.number || null,
    title: task.title,
    description: task.description || "",
    status: toUiStatus(task.status),
    priority: task.priority,
    dueDate: task.dueDate ? task.dueDate.toISOString() : null,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    estimatedHours: task.estimatedHours == null ? null : Number(task.estimatedHours),
    actualHours: task.actualHours == null ? null : Number(task.actualHours),
    assignedTo: assigneeIds[0] || metadata.assignedTo || undefined,
    assignedToIds: assigneeIds.length ? assigneeIds : Array.isArray(metadata.assignedToIds) ? metadata.assignedToIds : undefined,
    equipmentType: metadata.equipmentType || "truck",
    customerId: metadata.customerId || task.workOrder?.customerId || undefined,
    customerName: customerName || undefined,
    hourlyRate: metadata.hourlyRate == null ? undefined : Number(metadata.hourlyRate),
    offerId: metadata.offerId || task.workOrder?.offerId || undefined,
    approvedBy: metadata.approvedBy,
    approvedAt: metadata.approvedAt,
    invoiceId: metadata.invoiceId,
  };
};

const serializeCustomer = (customer) => ({
  id: customer.id,
  companyId: customer.companyId,
  name: customer.name,
  email: customer.email,
  phone: customer.phone,
  externalRef: customer.externalRef,
  registrationNo: customer.registrationNo,
  addressLine1: customer.addressLine1,
  addressLine2: customer.addressLine2,
  city: customer.city,
  postalCode: customer.postalCode,
  country: customer.country,
  status: customer.status,
  createdAt: customer.createdAt,
  updatedAt: customer.updatedAt,
});

const serializeProject = (project) => ({
  id: project.id,
  companyId: project.companyId,
  number: project.number,
  name: project.name,
  customerId: project.customerId,
  customerName: project.customer?.name || null,
  managerUserId: project.managerUserId,
  managerName: project.manager?.fullName || null,
  offerId: project.offerId,
  status: project.status,
  completedAt: project.completedAt,
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
});

const serializeWorkOrder = (workOrder) => ({
  id: workOrder.id,
  companyId: workOrder.companyId,
  number: workOrder.number,
  title: workOrder.title,
  projectId: workOrder.projectId,
  projectNumber: workOrder.project?.number || null,
  customerId: workOrder.customerId,
  customerName: workOrder.customer?.name || null,
  machineId: workOrder.machineId,
  offerId: workOrder.offerId,
  responsibleUserId: workOrder.responsibleUserId,
  responsibleName: workOrder.responsible?.fullName || null,
  billingMode: workOrder.billingMode,
  status: workOrder.status,
  completedAt: workOrder.completedAt,
  createdAt: workOrder.createdAt,
  updatedAt: workOrder.updatedAt,
  tasks: (workOrder.tasks || []).map(serializeTask),
});

const taskInclude = {
  assignees: { orderBy: { assignedAt: "asc" } },
  workOrder: { include: { customer: true } },
};

module.exports = {
  toUiStatus,
  toDbStatus,
  serializeTask,
  serializeCustomer,
  serializeProject,
  serializeWorkOrder,
  taskInclude,
};
