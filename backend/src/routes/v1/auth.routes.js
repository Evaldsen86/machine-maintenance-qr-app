const express = require("express");
const bcrypt = require("bcryptjs");
const env = require("../../config/env");
const { prisma } = require("../../lib/prisma");
const { signAccessToken } = require("../../utils/jwt");
const { ApiError } = require("../../utils/apiError");
const { capabilitiesFor } = require("../../utils/accessControl");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { createRateLimiter } = require("../../middleware/rateLimit");
const { loginBodySchema, refreshBodySchema, changePasswordBodySchema } = require("../../validators/authSchemas");
const { recordAuditLog } = require("../../services/auditLogService");
const { createSession, rotateRefreshToken, revokeSession, revokeUserSessions } = require("../../services/sessionService");
const { readCookie, refreshCookie, sessionHintCookie } = require("../../utils/cookies");
const { parseDurationMs } = require("../../utils/duration");

const router = express.Router();

const WINDOW = 15 * 60 * 1000;
const perAccount = createRateLimiter({
  windowMs: WINDOW,
  max: env.loginRateLimit,
  countOnlyFailures: true,
  key: (req) => `${req.ip}|${String(req.body.companySlug || "").toLowerCase()}|${String(req.body.email || "").toLowerCase()}`,
});
const perIp = createRateLimiter({ windowMs: WINDOW, max: env.loginRateLimit * 5, countOnlyFailures: true });
const refreshLimit = createRateLimiter({ windowMs: WINDOW, max: env.authRateLimit });
const passwordLimit = createRateLimiter({ windowMs: WINDOW, max: env.loginRateLimit, countOnlyFailures: true });

const DUMMY_HASH = bcrypt.hashSync("no-such-user-placeholder", 12);
const REFRESH_MAX_AGE = Math.floor(parseDurationMs(env.refreshExpiresIn, 14 * 86_400_000) / 1000);

const serializeUser = (user, auth) => ({
  id: user.id,
  email: user.email,
  fullName: user.fullName,
  companyId: user.companyId,
  isCompanyAdmin: user.isCompanyAdmin,
  mustChangePassword: Boolean(user.mustChangePassword),
  roles: auth.roles,
  permissions: auth.permissions,
  capabilities: capabilitiesFor(auth),
});

const authFromUser = (user) => {
  const assignments = (user.userRoles || []).filter((ur) => ur.companyId === user.companyId);
  return {
    isCompanyAdmin: user.isCompanyAdmin,
    roles: [...new Set(assignments.map((ur) => ur.role.code))],
    permissions: assignments.filter((ur) => ur.permission && !ur.permission.deletedAt).map((ur) => ur.permission.code),
  };
};

const auditMeta = (req) => ({
  ipAddress: req.ip,
  userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
});

const setRefreshCookie = (res, token) => {
  res.setHeader("Set-Cookie", [
    refreshCookie({
      name: env.refreshCookieName,
      value: token,
      maxAgeSec: REFRESH_MAX_AGE,
      secure: env.cookieSecure,
    }),
    sessionHintCookie({ maxAgeSec: REFRESH_MAX_AGE, secure: env.cookieSecure }),
  ]);
};

const clearRefreshCookie = (res) => {
  res.setHeader("Set-Cookie", [
    refreshCookie({ name: env.refreshCookieName, value: "", maxAgeSec: 0, secure: env.cookieSecure, clear: true }),
    sessionHintCookie({ maxAgeSec: 0, secure: env.cookieSecure, clear: true }),
  ]);
};

const readRefreshToken = (req) => req.body?.refreshToken || readCookie(req.headers.cookie, env.refreshCookieName);

const issueSessionResponse = async (req, res, user) => {
  const { session, refreshToken } = await createSession({ user, req });
  const auth = authFromUser(user);
  setRefreshCookie(res, refreshToken);
  return {
    success: true,
    token: signAccessToken(user, session.id),
    refreshToken,
    user: serializeUser(user, auth),
  };
};

router.post(
  "/login",
  validate({ body: loginBodySchema }),
  perIp,
  perAccount,
  asyncHandler(async (req, res) => {
    const { email, password, companySlug } = req.body;
    const slug = companySlug.trim().toLowerCase();
    const company = await prisma.company.findFirst({
      where: { slug, deletedAt: null, status: "active" },
    });

    const fail = async (user) => {
      if (company) {
        await recordAuditLog({
          companyId: company.id,
          actorUserId: user?.id || null,
          action: "login",
          entityType: "session",
          entityId: user?.id || null,
          details: { success: false, email: email.toLowerCase() },
          ...auditMeta(req),
        });
      }
      throw new ApiError(401, "Invalid credentials");
    };

    if (!company) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw new ApiError(401, "Invalid credentials");
    }

    const user = await prisma.user.findFirst({
      where: {
        companyId: company.id,
        email: { in: [...new Set([email, email.toLowerCase()])] },
        deletedAt: null,
        status: "active",
      },
      include: {
        userRoles: { where: { role: { deletedAt: null } }, include: { role: true, permission: true } },
      },
    });

    const matches = user ? await bcrypt.compare(password, user.passwordHash) : (await bcrypt.compare(password, DUMMY_HASH), false);
    if (!matches) await fail(user);

    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await recordAuditLog({
      companyId: company.id,
      actorUserId: user.id,
      action: "login",
      entityType: "session",
      entityId: user.id,
      details: { success: true },
      ...auditMeta(req),
    });

    res.json(await issueSessionResponse(req, res, user));
  })
);

router.post(
  "/refresh",
  refreshLimit,
  validate({ body: refreshBodySchema }),
  asyncHandler(async (req, res) => {
    const presented = readRefreshToken(req);
    const rotated = await rotateRefreshToken({ refreshToken: presented, req });
    const user = await prisma.user.findFirst({
      where: { id: rotated.user.id },
      include: { userRoles: { where: { role: { deletedAt: null } }, include: { role: true, permission: true } } },
    });
    setRefreshCookie(res, rotated.refreshToken);
    const auth = authFromUser(user);
    res.json({
      success: true,
      token: signAccessToken(user, rotated.session.id),
      refreshToken: rotated.refreshToken,
      user: serializeUser(user, auth),
    });
  })
);

router.post(
  "/logout",
  requireAuth,
  asyncHandler(async (req, res) => {
    await revokeSession(req.auth.sessionId, "logout");
    await recordAuditLog({
      companyId: req.auth.companyId,
      actorUserId: req.auth.userId,
      action: "logout",
      entityType: "session",
      entityId: req.auth.sessionId,
      ...auditMeta(req),
    });
    clearRefreshCookie(res);
    res.json({ success: true });
  })
);

router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.auth.userId },
      include: { userRoles: { where: { role: { deletedAt: null } }, include: { role: true, permission: true } } },
    });
    if (!user) throw new ApiError(401, "Authentication failed");
    res.json({ success: true, user: serializeUser(user, req.auth) });
  })
);

router.post(
  "/change-password",
  requireAuth,
  passwordLimit,
  validate({ body: changePasswordBodySchema }),
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.auth.userId } });
    if (!user) throw new ApiError(401, "Authentication failed");
    const ok = await bcrypt.compare(req.body.currentPassword, user.passwordHash);
    if (!ok) throw new ApiError(401, "Invalid credentials");
    if (req.body.currentPassword === req.body.newPassword) {
      throw new ApiError(400, "New password must be different");
    }
    const passwordHash = await bcrypt.hash(req.body.newPassword, 12);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });
    await revokeUserSessions(user.id, "password_change");
    await recordAuditLog({
      companyId: user.companyId,
      actorUserId: user.id,
      targetUserId: user.id,
      action: "update",
      entityType: "user_password",
      entityId: user.id,
      details: { reason: "self_change" },
      ...auditMeta(req),
    });
    clearRefreshCookie(res);
    res.json({ success: true });
  })
);

module.exports = router;
