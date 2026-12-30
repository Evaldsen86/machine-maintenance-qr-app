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
const { loginBodySchema } = require("../../validators/authSchemas");

const router = express.Router();

const WINDOW = 15 * 60 * 1000;
const perAccount = createRateLimiter({
  windowMs: WINDOW,
  max: env.loginRateLimit,
  countOnlyFailures: true,
  key: (req) => `${req.ip}|${req.body.email.toLowerCase()}`,
});
const perIp = createRateLimiter({ windowMs: WINDOW, max: env.loginRateLimit * 5, countOnlyFailures: true });

// Compared against when no user matches, so timing does not reveal accounts.
const DUMMY_HASH = bcrypt.hashSync("no-such-user-placeholder", 12);

const serializeUser = (user, auth) => ({
  id: user.id,
  email: user.email,
  fullName: user.fullName,
  companyId: user.companyId,
  isCompanyAdmin: user.isCompanyAdmin,
  roles: auth.roles,
  permissions: auth.permissions,
  capabilities: capabilitiesFor(auth),
});

router.post(
  "/login",
  validate({ body: loginBodySchema }),
  perIp,
  perAccount,
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;

    // The same email may exist in several companies; the password decides.
    const candidates = await prisma.user.findMany({
      where: {
        email: { in: [...new Set([email, email.toLowerCase()])] },
        deletedAt: null,
        status: "active",
        company: { status: "active", deletedAt: null },
      },
      include: {
        userRoles: { where: { role: { deletedAt: null } }, include: { role: true, permission: true } },
      },
      take: 5,
    });

    if (candidates.length === 0) await bcrypt.compare(password, DUMMY_HASH);
    const matches = [];
    for (const candidate of candidates) {
      if (await bcrypt.compare(password, candidate.passwordHash)) matches.push(candidate);
    }
    // Ambiguous matches are refused rather than guessing a company.
    if (matches.length !== 1) {
      throw new ApiError(401, "Invalid credentials");
    }
    const user = matches[0];

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const assignments = user.userRoles.filter((ur) => ur.companyId === user.companyId);
    const auth = {
      isCompanyAdmin: user.isCompanyAdmin,
      roles: [...new Set(assignments.map((ur) => ur.role.code))],
      permissions: assignments
        .filter((ur) => ur.permission && !ur.permission.deletedAt)
        .map((ur) => ur.permission.code),
    };
    res.json({ success: true, token: signAccessToken(user), user: serializeUser(user, auth) });
  })
);

router.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.auth.userId } });
    if (!user) throw new ApiError(401, "Authentication failed");
    res.json({ success: true, user: serializeUser(user, req.auth) });
  })
);

module.exports = router;
