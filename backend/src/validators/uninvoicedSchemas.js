const { z } = require("./common");
const { DELAY_REASONS } = require("../utils/uninvoicedAge");

const delayBodySchema = z.object({
  reason: z.enum(DELAY_REASONS),
  note: z.string().max(2000).optional().nullable(),
});

const sourceParamSchema = z.object({
  sourceId: z.string().uuid(),
});

module.exports = { delayBodySchema, sourceParamSchema };
