const { z, uuidParamSchema } = require("./common");

const uuid = z.string().uuid();

const money = z.number().min(0).max(1_000_000);

const createRateBodySchema = z
  .object({
    kind: z.enum(["cost", "sale"]),
    userId: uuid.optional().nullable(),
    customerId: uuid.optional().nullable(),
    workOrderId: uuid.optional().nullable(),
    hourlyRate: money,
    currency: z.string().trim().min(3).max(3).optional(),
    validFrom: z.string().datetime(),
    validTo: z.string().datetime().optional().nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "cost") {
      if (!value.userId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "userId is required for a cost rate", path: ["userId"] });
      if (value.customerId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "customerId is not allowed on a cost rate", path: ["customerId"] });
      if (value.workOrderId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "workOrderId is not allowed on a cost rate", path: ["workOrderId"] });
    }
    if (value.kind === "sale") {
      if (value.userId) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "userId is not allowed on a sales rate", path: ["userId"] });
      const hasCustomer = Boolean(value.customerId);
      const hasWorkOrder = Boolean(value.workOrderId);
      if (hasCustomer === hasWorkOrder) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "A sales rate needs exactly one of customerId or workOrderId",
          path: ["customerId"],
        });
      }
    }
  });

const listRatesQuerySchema = z.object({
  kind: z.enum(["cost", "sale"]).optional(),
  userId: uuid.optional(),
  customerId: uuid.optional(),
  workOrderId: uuid.optional(),
});

module.exports = {
  uuidParamSchema,
  createRateBodySchema,
  listRatesQuerySchema,
};
