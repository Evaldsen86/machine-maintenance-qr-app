const { prisma } = require("../lib/prisma");
const { normalizeRecipientConfig } = require("./notificationTypes");

/**
 * Resolve tenant-safe recipients from company notification settings.
 * Never returns users from another company.
 *
 * @param {string} companyId
 * @param {object} recipientConfig
 * @returns {Promise<Array<{ email: string, userId: string|null }>>}
 */
const resolveRecipients = async (companyId, recipientConfig) => {
  const cfg = normalizeRecipientConfig(recipientConfig);
  /** @type {Map<string, { email: string, userId: string|null }>} */
  const byEmail = new Map();

  const add = (email, userId = null) => {
    if (!email || typeof email !== "string") return;
    const key = email.trim().toLowerCase();
    if (!key.includes("@")) return;
    if (!byEmail.has(key)) {
      byEmail.set(key, { email: key, userId });
    } else if (userId && !byEmail.get(key).userId) {
      byEmail.set(key, { email: key, userId });
    }
  };

  if (cfg.userIds.length > 0) {
    const users = await prisma.user.findMany({
      where: {
        companyId,
        id: { in: cfg.userIds },
        deletedAt: null,
        status: "active",
      },
      select: { id: true, email: true },
    });
    for (const u of users) add(u.email, u.id);
  }

  if (cfg.roleCodes.length > 0) {
    const usersByRole = await prisma.user.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: "active",
        userRoles: {
          some: {
            companyId,
            role: {
              companyId,
              code: { in: cfg.roleCodes },
              deletedAt: null,
            },
          },
        },
      },
      select: { id: true, email: true },
    });
    for (const u of usersByRole) add(u.email, u.id);

    if (cfg.roleCodes.includes("admin")) {
      const admins = await prisma.user.findMany({
        where: {
          companyId,
          deletedAt: null,
          status: "active",
          isCompanyAdmin: true,
        },
        select: { id: true, email: true },
      });
      for (const u of admins) add(u.email, u.id);
    }
  }

  for (const email of cfg.externalEmails) add(email, null);

  return Array.from(byEmail.values());
};

module.exports = { resolveRecipients };
