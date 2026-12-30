const { createAdjustmentBodySchema } = require("../src/validators/adjustmentSchemas");

test("an adjustment reason must be non-empty", () => {
  const missing = createAdjustmentBodySchema.safeParse({
    timeEntryId: "11111111-1111-4111-8111-111111111111",
    correctedMinutes: 30,
    reason: "   ",
  });
  expect(missing.success).toBe(false);

  const ok = createAdjustmentBodySchema.safeParse({
    timeEntryId: "11111111-1111-4111-8111-111111111111",
    correctedMinutes: 30,
    reason: "Fiktiv begrundelse",
  });
  expect(ok.success).toBe(true);
});
