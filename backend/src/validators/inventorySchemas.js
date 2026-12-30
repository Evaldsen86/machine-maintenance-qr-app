const { z, uuidParamSchema } = require("./common");
const { parseDanishNumber } = require("../utils/danishNumber");

const danishNumber = z.union([z.number(), z.string()]).transform((value, ctx) => {
  const parsed = parseDanishNumber(value);
  if (parsed == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid number" });
    return z.NEVER;
  }
  return parsed;
});

const optionalDanishNumber = z.union([z.number(), z.string(), z.null()]).optional().transform((value, ctx) => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = parseDanishNumber(value);
  if (parsed == null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid number" });
    return z.NEVER;
  }
  return parsed;
});

const partBodySchema = z.object({
  name: z.string().min(1).max(500),
  partNumber: z.string().min(1).max(128),
  quantity: optionalDanishNumber,
  minQuantity: optionalDanishNumber,
  unit: z.string().max(32).optional(),
  unitPrice: optionalDanishNumber,
  purchasePrice: optionalDanishNumber,
  marginPercent: optionalDanishNumber,
  category: z.string().max(128).optional().nullable(),
  location: z.string().max(128).optional().nullable(),
  machineIds: z.array(z.string()).max(200).optional(),
  notes: z.string().max(2000).optional().nullable(),
});

const updatePartBodySchema = partBodySchema.partial();

const consumeBodySchema = z.object({
  quantity: danishNumber,
  sourceType: z.string().max(64).optional(),
  sourceId: z.string().max(128).optional(),
  note: z.string().max(500).optional(),
  sale: z
    .object({
      unitSalePrice: optionalDanishNumber,
      lineTotal: optionalDanishNumber,
      partName: z.string().max(500).optional(),
      partNumber: z.string().max(128).optional(),
      source: z.enum(["offer", "direct"]).optional(),
      offerId: z.string().max(128).optional(),
    })
    .optional(),
});

const consumeOfferBodySchema = z.object({
  offerId: z.string().min(1).max(128),
  parts: z
    .array(
      z.object({
        inventoryPartId: z.string().uuid(),
        quantity: danishNumber,
        unitSalePrice: optionalDanishNumber,
        lineTotal: optionalDanishNumber,
        partName: z.string().max(500).optional(),
        partNumber: z.string().max(128).optional(),
      })
    )
    .min(1)
    .max(200),
});

const changeBodySchema = z.object({
  delta: danishNumber,
  sourceType: z.string().max(64).optional(),
  sourceId: z.string().max(128).optional(),
});

const importBodySchema = z.object({
  parts: z.array(partBodySchema.partial().extend({
    name: z.string().max(500).optional(),
    partNumber: z.string().max(128).optional(),
  })).min(1).max(5000),
});

const reservationBodySchema = z.object({
  quantity: danishNumber,
  note: z.string().max(500).optional(),
});

const listQuerySchema = z.object({
  q: z.string().max(200).optional(),
  inventoryPartId: z.string().uuid().optional(),
});

const reservationParamSchema = z.object({
  reservationId: z.string().uuid(),
});

module.exports = {
  uuidParamSchema,
  partBodySchema,
  updatePartBodySchema,
  consumeBodySchema,
  consumeOfferBodySchema,
  changeBodySchema,
  importBodySchema,
  reservationBodySchema,
  listQuerySchema,
  reservationParamSchema,
};
