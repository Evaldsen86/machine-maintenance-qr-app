const { z } = require("./common");

const uuid = z.string().uuid();

const timeEntryPartSchema = z.object({
  inventoryPartId: uuid.optional().nullable(),
  name: z.string().min(1).max(500),
  partNumber: z.string().max(128).optional(),
  quantity: z.number().positive().max(1_000_000),
  unitPrice: z.number().min(0).max(1_000_000_000).optional(),
});

const startTimeEntryBodySchema = z.object({
  machineId: uuid.optional(),
  taskId: uuid.optional(),
  customerId: uuid.optional(),
  offerId: uuid.optional(),
  equipmentType: z.string().max(64).optional(),
  description: z.string().max(5000).optional(),
});

const stopTimeEntryBodySchema = z.object({
  endTime: z.string().datetime().optional(),
  breakMinutes: z.number().int().min(0).max(24 * 60).optional(),
  billableMinutes: z.number().int().min(0).optional(),
  description: z.string().max(5000).optional(),
  technicianNotes: z.string().max(5000).optional(),
  parts: z.array(timeEntryPartSchema).max(200).optional(),
  partsRevision: z.number().int().positive().max(1_000_000_000).optional(),
});

const patchTimeEntryBodySchema = z
  .object({
    description: z.string().max(5000).optional(),
    technicianNotes: z.string().max(5000).optional(),
    breakMinutes: z.number().int().min(0).max(24 * 60).optional(),
    billableMinutes: z.number().int().min(0).optional(),
    startTime: z.string().datetime().optional(),
    endTime: z.string().datetime().optional(),
    machineId: uuid.optional().nullable(),
    taskId: uuid.optional().nullable(),
    parts: z.array(timeEntryPartSchema).max(200).optional(),
    partsRevision: z.number().int().positive().max(1_000_000_000).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "At least one field required" });

const createManualTimeEntryBodySchema = z.object({
  machineId: uuid.optional(),
  taskId: uuid.optional(),
  customerId: uuid.optional(),
  offerId: uuid.optional(),
  equipmentType: z.string().max(64).optional(),
  description: z.string().max(5000).optional(),
  technicianNotes: z.string().max(5000).optional(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  breakMinutes: z.number().int().min(0).max(24 * 60).optional(),
  billableMinutes: z.number().int().min(0).optional(),
  nonBillableMinutes: z.number().int().min(0).optional(),
  parts: z.array(timeEntryPartSchema).max(200).optional(),
  submit: z.boolean().optional(),
});

const listTimeEntriesQuerySchema = z.object({
  status: z.enum(["completed", "approved", "rejected", "active", "submitted"]).optional(),
  userId: uuid.optional(),
  machineId: uuid.optional(),
  taskId: uuid.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  archivedOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

const batchApproveBodySchema = z.object({
  ids: z.array(uuid).min(1).max(100),
  leaderNotes: z.string().max(5000).optional(),
});

const leaderNotesBodySchema = z.object({
  leaderNotes: z.string().min(1).max(5000),
});

const optionalLeaderNotesBodySchema = z.object({
  leaderNotes: z.string().max(5000).optional(),
});

const adminOverrideBodySchema = z.object({
  reason: z.string().min(1).max(2000),
  description: z.string().max(5000).optional(),
  technicianNotes: z.string().max(5000).optional(),
  leaderNotes: z.string().max(5000).optional(),
  breakMinutes: z.number().int().min(0).max(24 * 60).optional(),
  billableMinutes: z.number().int().min(0).optional(),
  durationMinutes: z.number().int().min(0).optional(),
  status: z
    .enum([
      "draft",
      "active",
      "submitted",
      "approved",
      "rejected",
      "correction_requested",
      "exported_to_payroll",
      "invoiced",
      "archived",
    ])
    .optional(),
});

const timeEntryIdParamSchema = z.object({
  id: uuid,
});

const historyQuerySchema = z.object({
  includeArchived: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

module.exports = {
  timeEntryPartSchema,
  startTimeEntryBodySchema,
  stopTimeEntryBodySchema,
  patchTimeEntryBodySchema,
  createManualTimeEntryBodySchema,
  listTimeEntriesQuerySchema,
  batchApproveBodySchema,
  leaderNotesBodySchema,
  optionalLeaderNotesBodySchema,
  adminOverrideBodySchema,
  timeEntryIdParamSchema,
  historyQuerySchema,
};
