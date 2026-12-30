const { z, uuidParamSchema } = require("./common");

const machineStatusSchema = z.enum(["active", "inactive", "maintenance", "repair", "retired"]);

const equipmentItemSchema = z.object({
  id: z.string().max(80).optional(),
  type: z.string().min(1).max(80),
  brand: z.string().max(200).optional().nullable(),
  model: z.string().min(1).max(200),
  serialNumber: z.string().max(200).optional().nullable(),
  year: z.string().max(20).optional().nullable(),
  nextServiceDate: z.string().max(40).optional().nullable(),
  lastServiceDate: z.string().max(40).optional().nullable(),
  specifications: z.record(z.any()).optional(),
  images: z.array(z.string().max(500_000)).max(20).optional(),
  models3D: z.array(z.any()).max(20).optional(),
  manuals: z.array(z.string().max(2000)).max(20).optional(),
});

const machineFields = {
  name: z.string().min(1).max(200),
  model: z.string().min(1).max(200),
  brand: z.string().max(200).optional(),
  serialNumber: z.string().min(1).max(200),
  status: machineStatusSchema.optional(),
  description: z.string().max(5000).optional(),
  locationName: z.string().max(200).optional(),
  locationAddress: z.string().max(300).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  specifications: z.record(z.any()).optional(),
  metadata: z.record(z.any()).optional(),
  year: z.string().max(20).optional(),
  equipment: z.array(equipmentItemSchema).max(40).optional(),
};

const createMachineBodySchema = z.object(machineFields);

const updateMachineBodySchema = createMachineBodySchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field required");

const listMachinesQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
});

module.exports = {
  createMachineBodySchema,
  updateMachineBodySchema,
  machineIdParamSchema: uuidParamSchema,
  listMachinesQuerySchema,
};
