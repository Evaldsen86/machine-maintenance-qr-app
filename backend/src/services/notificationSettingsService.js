const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("../services/auditLogService");
const { isAdmin } = require("../utils/timeEntryRoles");
const {
  NOTIFICATION_TYPES,
  DEFAULT_RECIPIENT_CONFIG,
  normalizeRecipientConfig,
} = require("../email/notificationTypes");

const KNOWN_TYPES = new Set(Object.values(NOTIFICATION_TYPES));

const defaultForType = (notificationType) => ({
  notificationType,
  enabled: false,
  recipientConfig: { ...DEFAULT_RECIPIENT_CONFIG },
  reminderConfig: null,
});

const assertAdmin = (auth) => {
  if (!isAdmin(auth)) throw new ApiError(403, "Admin access required");
};

const getSetting = async (companyId, notificationType) => {
  const row = await prisma.companyNotificationSetting.findUnique({
    where: {
      companyId_notificationType: { companyId, notificationType },
    },
  });
  if (!row) {
    return {
      id: null,
      companyId,
      ...defaultForType(notificationType),
      createdAt: null,
      updatedAt: null,
    };
  }
  return {
    id: row.id,
    companyId: row.companyId,
    notificationType: row.notificationType,
    enabled: row.enabled,
    recipientConfig: normalizeRecipientConfig(row.recipientConfig),
    reminderConfig: row.reminderConfig,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const listSettings = async (auth) => {
  assertAdmin(auth);
  const rows = await prisma.companyNotificationSetting.findMany({
    where: { companyId: auth.companyId },
    orderBy: { notificationType: "asc" },
  });

  const byType = new Map(rows.map((r) => [r.notificationType, r]));
  const types = Object.values(NOTIFICATION_TYPES);

  return types.map((notificationType) => {
    const row = byType.get(notificationType);
    if (!row) {
      return {
        id: null,
        companyId: auth.companyId,
        ...defaultForType(notificationType),
        createdAt: null,
        updatedAt: null,
      };
    }
    return {
      id: row.id,
      companyId: row.companyId,
      notificationType: row.notificationType,
      enabled: row.enabled,
      recipientConfig: normalizeRecipientConfig(row.recipientConfig),
      reminderConfig: row.reminderConfig,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
};

/**
 * Validate that selected user IDs and role codes belong to this company.
 */
const validateRecipientConfig = async (companyId, recipientConfig) => {
  const cfg = normalizeRecipientConfig(recipientConfig);

  if (cfg.userIds.length > 0) {
    const found = await prisma.user.findMany({
      where: {
        companyId,
        id: { in: cfg.userIds },
        deletedAt: null,
      },
      select: { id: true },
    });
    if (found.length !== cfg.userIds.length) {
      throw new ApiError(400, "One or more recipient users are invalid for this company");
    }
  }

  if (cfg.roleCodes.length > 0) {
    const roles = await prisma.role.findMany({
      where: {
        companyId,
        code: { in: cfg.roleCodes },
        deletedAt: null,
      },
      select: { code: true },
    });
    const foundCodes = new Set(roles.map((r) => r.code));
    // Allow "admin" even if only isCompanyAdmin flag is used
    const missing = cfg.roleCodes.filter((c) => !foundCodes.has(c) && c !== "admin");
    if (missing.length > 0) {
      throw new ApiError(400, `Unknown role codes for this company: ${missing.join(", ")}`);
    }
  }

  for (const email of cfg.externalEmails) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, `Invalid external email: ${email}`);
    }
  }

  return cfg;
};

const upsertSetting = async (auth, notificationType, body, req) => {
  assertAdmin(auth);
  if (!KNOWN_TYPES.has(notificationType)) {
    throw new ApiError(400, `Unknown notification type: ${notificationType}`);
  }

  const recipientConfig = await validateRecipientConfig(
    auth.companyId,
    body.recipientConfig ?? DEFAULT_RECIPIENT_CONFIG
  );

  const enabled = Boolean(body.enabled);
  const reminderConfig =
    body.reminderConfig === undefined ? undefined : body.reminderConfig;

  const row = await prisma.$transaction(async (tx) => {
    const saved = await tx.companyNotificationSetting.upsert({
      where: {
        companyId_notificationType: {
          companyId: auth.companyId,
          notificationType,
        },
      },
      create: {
        companyId: auth.companyId,
        notificationType,
        enabled,
        recipientConfig,
        reminderConfig: reminderConfig ?? undefined,
      },
      update: {
        enabled,
        recipientConfig,
        ...(reminderConfig !== undefined ? { reminderConfig } : {}),
      },
    });
    await recordAuditLog({
      tx,
      companyId: auth.companyId,
      actorUserId: auth.userId,
      action: "update",
      entityType: "company_notification_setting",
      entityId: saved.id,
      details: {
        notificationType,
        enabled,
        recipientConfig,
      },
      ipAddress: req?.ip,
      userAgent: req?.get?.("user-agent"),
    });
    return saved;
  });

  return {
    id: row.id,
    companyId: row.companyId,
    notificationType: row.notificationType,
    enabled: row.enabled,
    recipientConfig: normalizeRecipientConfig(row.recipientConfig),
    reminderConfig: row.reminderConfig,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

module.exports = {
  listSettings,
  getSetting,
  upsertSetting,
  defaultForType,
  validateRecipientConfig,
  KNOWN_TYPES,
};
