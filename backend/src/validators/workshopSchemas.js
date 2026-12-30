const { z, uuidParamSchema } = require("./common");

const optionalText = (max) => z.string().trim().max(max).optional().nullable();
const uuid = z.string().uuid();

const customerBodyFields = {
  name: z.string().trim().min(1).max(200),
  email: z.union([z.literal(""), z.string().trim().email().max(200), z.null()]).optional(),
  phone: optionalText(50),
  externalRef: optionalText(100),
  registrationNo: optionalText(50),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(100),
  postalCode: optionalText(20),
  country: optionalText(100),
  status: z.enum(["active", "inactive"]).optional(),
};

const createCustomerBodySchema = z.object(customerBodyFields);
const updateCustomerBodySchema = createCustomerBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field required");

const listCustomersQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
});

const createProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  customerId: uuid,
  managerUserId: uuid.optional(),
  offerId: uuid.optional().nullable(),
  number: z.string().trim().min(1).max(40).optional(),
  status: z.enum(["open", "in_progress", "completed", "canceled"]).optional(),
});

const updateProjectBodySchema = createProjectBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field required");

const billingModeSchema = z.enum(["time_and_material", "fixed_price", "non_billable"]);

const createWorkOrderBodySchema = z.object({
  title: z.string().trim().min(1).max(200),
  number: z.string().trim().min(1).max(40).optional(),
  projectId: uuid.optional().nullable(),
  customerId: uuid.optional().nullable(),
  machineId: uuid.optional().nullable(),
  offerId: uuid.optional().nullable(),
  responsibleUserId: uuid.optional(),
  billingMode: billingModeSchema.optional(),
  status: z.enum(["open", "in_progress", "completed", "canceled"]).optional(),
});

const updateWorkOrderBodySchema = createWorkOrderBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, "At least one field required");

const taskStatusSchema = z.enum([
  "pending",
  "ready-for-repair",
  "ready_for_repair",
  "awaiting-parts",
  "awaiting_parts",
  "in-progress",
  "in_progress",
  "completed",
  "canceled",
  "approved",
  "invoiced",
]);

const createTaskBodySchema = z.object({
  machineId: uuid,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).optional().nullable(),
  status: taskStatusSchema.optional(),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  dueDate: z.string().max(40).optional().nullable(),
  estimatedHours: z.number().min(0).max(10000).optional().nullable(),
  equipmentType: z.string().max(40).optional(),
  customerId: uuid.optional().nullable(),
  customerName: z.string().trim().max(200).optional().nullable(),
  hourlyRate: z.number().min(0).max(100000).optional().nullable(),
  assignedTo: z.string().max(80).optional().nullable(),
  assignedToIds: z.array(z.string().max(80)).max(20).optional(),
  workOrderId: uuid.optional().nullable(),
  offerId: z.string().max(80).optional().nullable(),
  approvedBy: z.string().max(200).optional().nullable(),
  approvedAt: z.string().max(40).optional().nullable(),
});

const updateTaskBodySchema = createTaskBodySchema
  .omit({ machineId: true })
  .partial()
  .extend({
    machineId: uuid.optional(),
    invoiceId: uuid.optional().nullable(),
  })
  .refine((value) => Object.keys(value).length > 0, "At least one field required");

const listTasksQuerySchema = z.object({
  machineId: uuid.optional(),
  workOrderId: uuid.optional(),
});

const attachTaskBodySchema = z.object({
  taskId: uuid,
});

module.exports = {
  uuidParamSchema,
  createCustomerBodySchema,
  updateCustomerBodySchema,
  listCustomersQuerySchema,
  createProjectBodySchema,
  updateProjectBodySchema,
  createWorkOrderBodySchema,
  updateWorkOrderBodySchema,
  createTaskBodySchema,
  updateTaskBodySchema,
  listTasksQuerySchema,
  attachTaskBodySchema,
};
