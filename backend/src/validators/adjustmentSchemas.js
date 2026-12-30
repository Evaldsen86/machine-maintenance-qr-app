const { z, uuidParamSchema } = require("./common");

const createAdjustmentBodySchema = z
  .object({
    timeEntryId: z.string().uuid(),
    domain: z.enum(["payroll", "billing", "both"]).optional(),
    kind: z.enum(["correction", "reversal"]).optional(),
    correctedMinutes: z.number().int().min(0).max(24 * 60).optional(),
    correctedHourlyRate: z.number().min(0).max(1_000_000).optional(),
    reason: z.string().trim().min(1).max(2000),
  })
  .superRefine((value, ctx) => {
    const kind = value.kind || "correction";
    if (kind === "correction" && value.correctedMinutes == null && value.correctedHourlyRate == null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "correctedMinutes or correctedHourlyRate is required",
        path: ["correctedMinutes"],
      });
    }
  });

const listAdjustmentsQuerySchema = z.object({
  timeEntryId: z.string().uuid().optional(),
  payrollExportId: z.string().uuid().optional(),
  invoiceId: z.string().uuid().optional(),
});

const addAdjustmentsBodySchema = z.object({
  adjustmentIds: z.array(z.string().uuid()).min(1).max(500),
});

module.exports = {
  uuidParamSchema,
  createAdjustmentBodySchema,
  listAdjustmentsQuerySchema,
  addAdjustmentsBodySchema,
};
