const { z, uuidParamSchema } = require("./common");

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

const createPeriodBodySchema = z
  .object({
    periodStart: dateOnly,
    periodEnd: dateOnly,
  })
  .superRefine((value, ctx) => {
    if (value.periodEnd < value.periodStart) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "periodEnd must be on or after periodStart", path: ["periodEnd"] });
    }
  });

const createExportBodySchema = z.object({
  payrollPeriodId: z.string().uuid(),
});

const addLinesBodySchema = z.object({
  timeEntryIds: z.array(z.string().uuid()).min(1).max(500),
});

const addAdjustmentsBodySchema = z.object({
  adjustmentIds: z.array(z.string().uuid()).min(1).max(500),
});

const payrollCandidatesQuerySchema = z.object({
  payrollPeriodId: z.string().uuid(),
});

const lineParamSchema = z.object({
  id: z.string().uuid(),
  lineId: z.string().uuid(),
});

module.exports = {
  uuidParamSchema,
  createPeriodBodySchema,
  createExportBodySchema,
  addLinesBodySchema,
  addAdjustmentsBodySchema,
  payrollCandidatesQuerySchema,
  lineParamSchema,
};
