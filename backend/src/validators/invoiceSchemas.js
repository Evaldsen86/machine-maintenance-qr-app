const { z, uuidParamSchema } = require("./common");

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

const createDraftBodySchema = z.object({
  billableItemIds: z.array(z.string().uuid()).max(500).optional(),
  saleLineIds: z.array(z.string().uuid()).max(500).optional(),
  customerId: z.string().uuid().optional(),
  customerName: z.string().min(1).max(200).optional(),
  notes: z.string().max(4000).optional().nullable(),
  dueDate: dateOnly.optional(),
  issueDate: dateOnly.optional(),
});

const patchDraftBodySchema = z.object({
  notes: z.string().max(4000).optional().nullable(),
  dueDate: dateOnly.optional().nullable(),
});

const sourceTraceParamSchema = z.object({
  sourceType: z.enum(["time", "material", "stock_movement", "time_entry_part", "sale"]),
  sourceId: z.string().uuid(),
});

module.exports = {
  uuidParamSchema,
  createDraftBodySchema,
  patchDraftBodySchema,
  sourceTraceParamSchema,
};
