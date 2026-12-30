const { z, uuidParamSchema } = require("./common");
const { passwordSchema } = require("./authSchemas");

const createUserBodySchema = z.object({
  email: z.string().email(),
  fullName: z.string().min(2).max(200),
  password: passwordSchema,
  phone: z.string().max(50).optional(),
  isCompanyAdmin: z.boolean().optional(),
  roleCodes: z.array(z.string().min(2).max(100)).max(20).optional(),
});

const updateUserBodySchema = z
  .object({
    fullName: z.string().min(2).max(200).optional(),
    phone: z.string().max(50).nullable().optional(),
    status: z.enum(["active", "invited", "disabled"]).optional(),
    isCompanyAdmin: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "At least one field required");

const assignRoleBodySchema = z.object({
  roleCode: z.string().min(2).max(100),
});

const roleCodeParamSchema = z.object({
  id: z.string().uuid(),
  roleCode: z.string().min(2).max(100),
});

module.exports = {
  createUserBodySchema,
  updateUserBodySchema,
  userIdParamSchema: uuidParamSchema,
  assignRoleBodySchema,
  roleCodeParamSchema,
};
