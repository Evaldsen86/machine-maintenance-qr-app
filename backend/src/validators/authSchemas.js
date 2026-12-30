const { z } = require("./common");

const passwordSchema = z.string().min(12).max(128);

const loginBodySchema = z.object({
  companySlug: z.string().min(1).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(128),
});

const refreshBodySchema = z
  .object({
    refreshToken: z.string().min(20).max(200).optional(),
  })
  .optional()
  .default({});

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(8).max(128),
  newPassword: passwordSchema,
});

const resetPasswordBodySchema = z.object({
  temporaryPassword: passwordSchema,
});

module.exports = {
  passwordSchema,
  loginBodySchema,
  refreshBodySchema,
  changePasswordBodySchema,
  resetPasswordBodySchema,
};
