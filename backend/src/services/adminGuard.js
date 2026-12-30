const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");

const adminWhere = (companyId) => ({
  companyId,
  deletedAt: null,
  status: "active",
  OR: [{ isCompanyAdmin: true }, { userRoles: { some: { role: { code: "admin", deletedAt: null } } } }],
});

const countActiveAdmins = (companyId, tx) => (tx || prisma).user.count({ where: adminWhere(companyId) });

const userIsAdmin = (user) =>
  Boolean(user?.isCompanyAdmin || user?.userRoles?.some((ur) => ur.role?.code === "admin" && !ur.role.deletedAt));

const assertNotLastAdmin = async ({ companyId, user, nextIsAdmin, nextStatus, tx }) => {
  if (!userIsAdmin(user)) return;
  const staysActive = (nextStatus || user.status) === "active";
  const staysAdmin = nextIsAdmin === undefined ? true : Boolean(nextIsAdmin);
  if (staysActive && staysAdmin) return;
  const remaining = await countActiveAdmins(companyId, tx);
  if (remaining <= 1) throw new ApiError(409, "The last administrator cannot be removed");
};

module.exports = { countActiveAdmins, userIsAdmin, assertNotLastAdmin };
