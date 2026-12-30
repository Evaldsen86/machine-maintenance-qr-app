const express = require("express");
const bcrypt = require("bcryptjs");
const { prisma } = require("../../lib/prisma");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant, withTenantScope } = require("../../middleware/tenant");
const { requireAdmin } = require("../../middleware/authorize");
const { isLeader } = require("../../utils/timeEntryRoles");
const {
  createUserBodySchema,
  updateUserBodySchema,
  userIdParamSchema,
  assignRoleBodySchema,
  roleCodeParamSchema,
} = require("../../validators/userSchemas");
const { resetPasswordBodySchema } = require("../../validators/authSchemas");
const { ApiError } = require("../../utils/apiError");
const { recordAuditLog } = require("../../services/auditLogService");
const { revokeUserSessions } = require("../../services/sessionService");
const { assertNotLastAdmin, userIsAdmin, withCompanyAdminLock } = require("../../services/adminGuard");

const router = express.Router();

router.use(requireAuth, requireTenant);

const roleInclude = {
  userRoles: {
    where: { role: { deletedAt: null } },
    include: { role: { select: { id: true, code: true, name: true } } },
  },
};

const serializeUser = (user, includePrivate) => {
  const roles = (user.userRoles || []).map((ur) => ({ code: ur.role.code, name: ur.role.name }));
  if (!includePrivate) return { id: user.id, fullName: user.fullName, roles };
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    status: user.status,
    isCompanyAdmin: user.isCompanyAdmin,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    roles,
  };
};

const loadCompanyUser = async (req, tx) => {
  const user = await (tx || prisma).user.findFirst({
    where: withTenantScope({ id: req.params.id, deletedAt: null }, req),
    include: roleInclude,
  });
  if (!user) throw new ApiError(404, "User not found");
  return user;
};

const assignRole = async ({ companyId, userId, roleCode, assignedBy }) => {
  const role = await prisma.role.findFirst({ where: { companyId, code: roleCode, deletedAt: null } });
  if (!role) throw new ApiError(404, "Role not found");
  const existing = await prisma.userRole.findFirst({
    where: { companyId, userId, roleId: role.id, permissionId: null },
  });
  if (existing) return role;
  await prisma.userRole.create({ data: { companyId, userId, roleId: role.id, assignedBy } });
  return role;
};

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const users = await prisma.user.findMany({
      where: withTenantScope({ deletedAt: null }, req),
      orderBy: { createdAt: "desc" },
      include: roleInclude,
    });
    const privileged = isLeader(req.auth);
    res.json({ success: true, data: users.map((user) => serializeUser(user, privileged)) });
  })
);

router.post(
  "/",
  requireAdmin,
  validate({ body: createUserBodySchema }),
  asyncHandler(async (req, res) => {
    const { password, roleCodes = [], ...rest } = req.body;
    const passwordHash = await bcrypt.hash(password, 12);

    const existing = await prisma.user.findFirst({
      where: withTenantScope({ email: rest.email.toLowerCase(), deletedAt: null }, req),
      select: { id: true },
    });
    if (existing) throw new ApiError(409, "User with this email already exists in company");

    const user = await prisma.user.create({
      data: {
        ...rest,
        email: rest.email.toLowerCase(),
        passwordHash,
        companyId: req.tenant.companyId,
        mustChangePassword: true,
      },
    });

    for (const code of [...new Set(roleCodes)]) {
      await assignRole({ companyId: req.tenant.companyId, userId: user.id, roleCode: code, assignedBy: req.auth.userId });
    }

    await recordAuditLog({
      companyId: req.tenant.companyId,
      actorUserId: req.auth.userId,
      targetUserId: user.id,
      action: "create",
      entityType: "user",
      entityId: user.id,
      details: { roleCodes },
    });

    const created = await prisma.user.findUnique({ where: { id: user.id }, include: roleInclude });
    res.status(201).json({ success: true, data: serializeUser(created, true) });
  })
);

router.patch(
  "/:id",
  requireAdmin,
  validate({ params: userIdParamSchema, body: updateUserBodySchema }),
  asyncHandler(async (req, res) => {
    const { user, updated } = await withCompanyAdminLock(req.tenant.companyId, async (tx) => {
      const user = await loadCompanyUser(req, tx);
      const nextIsAdmin =
        req.body.isCompanyAdmin === undefined
          ? userIsAdmin(user)
          : Boolean(req.body.isCompanyAdmin) || user.userRoles.some((ur) => ur.role.code === "admin");
      await assertNotLastAdmin({
        companyId: req.tenant.companyId,
        user,
        nextIsAdmin,
        nextStatus: req.body.status,
        tx,
      });
      const updated = await tx.user.update({
        where: { id: user.id },
        data: req.body,
        include: roleInclude,
      });
      return { user, updated };
    });

    if (req.body.status && req.body.status !== user.status) {
      if (req.body.status !== "active") await revokeUserSessions(user.id, "status_change");
      await recordAuditLog({
        companyId: req.tenant.companyId,
        actorUserId: req.auth.userId,
        targetUserId: user.id,
        action: "status_change",
        entityType: "user",
        entityId: user.id,
        details: { from: user.status, to: req.body.status },
      });
    } else if (req.body.isCompanyAdmin !== undefined && req.body.isCompanyAdmin !== user.isCompanyAdmin) {
      await revokeUserSessions(user.id, "role_change");
      await recordAuditLog({
        companyId: req.tenant.companyId,
        actorUserId: req.auth.userId,
        targetUserId: user.id,
        action: req.body.isCompanyAdmin ? "assign" : "unassign",
        entityType: "user_role",
        entityId: user.id,
        details: { isCompanyAdmin: req.body.isCompanyAdmin },
      });
    }

    res.json({ success: true, data: serializeUser(updated, true) });
  })
);

router.post(
  "/:id/roles",
  requireAdmin,
  validate({ params: userIdParamSchema, body: assignRoleBodySchema }),
  asyncHandler(async (req, res) => {
    const user = await loadCompanyUser(req);
    const role = await assignRole({
      companyId: req.tenant.companyId,
      userId: user.id,
      roleCode: req.body.roleCode,
      assignedBy: req.auth.userId,
    });
    await revokeUserSessions(user.id, "role_change");
    await recordAuditLog({
      companyId: req.tenant.companyId,
      actorUserId: req.auth.userId,
      targetUserId: user.id,
      action: "assign",
      entityType: "user_role",
      entityId: user.id,
      details: { roleCode: role.code },
    });
    const updated = await loadCompanyUser(req);
    res.json({ success: true, data: serializeUser(updated, true) });
  })
);

router.delete(
  "/:id/roles/:roleCode",
  requireAdmin,
  validate({ params: roleCodeParamSchema }),
  asyncHandler(async (req, res) => {
    const { user, roleCode } = await withCompanyAdminLock(req.tenant.companyId, async (tx) => {
      const user = await loadCompanyUser(req, tx);
      if (req.params.roleCode === "admin") {
        await assertNotLastAdmin({
          companyId: req.tenant.companyId,
          user,
          nextIsAdmin: Boolean(user.isCompanyAdmin),
          tx,
        });
      }
      const role = await tx.role.findFirst({
        where: { companyId: req.tenant.companyId, code: req.params.roleCode, deletedAt: null },
      });
      if (!role) throw new ApiError(404, "Role not found");
      await tx.userRole.deleteMany({
        where: { companyId: req.tenant.companyId, userId: user.id, roleId: role.id },
      });
      return { user, roleCode: role.code };
    });
    await revokeUserSessions(user.id, "role_change");
    await recordAuditLog({
      companyId: req.tenant.companyId,
      actorUserId: req.auth.userId,
      targetUserId: user.id,
      action: "unassign",
      entityType: "user_role",
      entityId: user.id,
      details: { roleCode },
    });
    const updated = await loadCompanyUser(req);
    res.json({ success: true, data: serializeUser(updated, true) });
  })
);

router.post(
  "/:id/reset-password",
  requireAdmin,
  validate({ params: userIdParamSchema, body: resetPasswordBodySchema }),
  asyncHandler(async (req, res) => {
    const user = await loadCompanyUser(req);
    const passwordHash = await bcrypt.hash(req.body.temporaryPassword, 12);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: true },
    });
    await revokeUserSessions(user.id, "password_reset");
    await recordAuditLog({
      companyId: req.tenant.companyId,
      actorUserId: req.auth.userId,
      targetUserId: user.id,
      action: "update",
      entityType: "user_password",
      entityId: user.id,
      details: { reason: "admin_reset" },
    });
    res.json({ success: true });
  })
);

module.exports = router;
