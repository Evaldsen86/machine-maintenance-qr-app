const { z } = require("zod");

const recipientConfigSchema = z.object({
  userIds: z.array(z.string().uuid()).default([]),
  roleCodes: z.array(z.string().min(1).max(64)).default([]),
  externalEmails: z.array(z.string().email()).default([]),
});

const notificationTypeParamSchema = z.object({
  type: z.string().min(1).max(100),
});

const upsertNotificationSettingBodySchema = z.object({
  enabled: z.boolean(),
  recipientConfig: recipientConfigSchema,
  reminderConfig: z.record(z.any()).nullable().optional(),
});

module.exports = {
  recipientConfigSchema,
  notificationTypeParamSchema,
  upsertNotificationSettingBodySchema,
};
