const { z } = require("./common");

const listAuditLogsQuerySchema = z.object({
  action: z
    .enum([
      "create",
      "update",
      "delete",
      "restore",
      "login",
      "logout",
      "upload",
      "download",
      "status_change",
      "assign",
      "unassign",
      "submit",
      "approve",
      "reject",
      "export",
      "archive",
    ])
    .optional(),
  entityType: z.string().trim().min(1).max(80).optional(),
  entityId: z.string().uuid().optional(),
  actorUserId: z.string().uuid().optional(),
  from: z.string().min(1).max(40).optional(),
  to: z.string().min(1).max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(10000).optional(),
});

module.exports = { listAuditLogsQuerySchema };
