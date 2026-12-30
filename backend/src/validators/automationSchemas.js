const { z } = require("./common");

// Type-specific fields are validated against the rule registry in the service.
const config = {
  enabled: z.boolean().optional(),
  conditions: z.record(z.any()).optional(),
  schedule: z.record(z.any()).optional(),
  recipientConfig: z.record(z.any()).optional(),
  emailEnabled: z.boolean().optional(),
  inAppEnabled: z.boolean().optional(),
  escalation: z.array(z.record(z.any())).max(3).optional(),
  timezone: z.string().min(1).max(64).optional(),
};

module.exports = {
  createRuleSchema: z.object({ ruleType: z.string().max(100), ...config }).strict(),
  updateRuleSchema: z.object({ version: z.number().int().optional(), ...config }).strict(),
  timezoneSchema: z.object({ timezone: z.string().min(1).max(64) }).strict(),
  listQuerySchema: z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  notificationsQuerySchema: z.object({ offset: z.coerce.number().int().min(0).max(1000).optional() }),
};
