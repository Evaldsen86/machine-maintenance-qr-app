const { prisma } = require("../lib/prisma");
const { verifyAccessToken } = require("../utils/jwt");
const { ApiError } = require("../utils/apiError");
const { loadActiveSession } = require("../services/sessionService");

const PASSWORD_CHANGE_PATHS = new Set([
  "/api/v1/auth/me",
  "/api/v1/auth/logout",
  "/api/v1/auth/change-password",
]);

const extractBearer = (header) => {
  if (!header || typeof header !== "string") return null;
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) return null;
  return token;
};

const requireAuth = async (req, _res, next) => {
  try {
    const token = extractBearer(req.headers.authorization);
    if (!token) throw new ApiError(401, "Missing or invalid authorization header");

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      throw new ApiError(401, "Invalid or expired token");
    }
    if (typeof payload.sub !== "string" || typeof payload.companyId !== "string" || typeof payload.sid !== "string") {
      throw new ApiError(401, "Invalid or expired token");
    }
    const session = await loadActiveSession(payload.sid, payload.sub, payload.companyId);
    if (!session) throw new ApiError(401, "Invalid or expired token");

    const user = await prisma.user.findFirst({
      where: {
        id: payload.sub,
        companyId: payload.companyId,
        deletedAt: null,
        status: "active",
        company: { status: "active", deletedAt: null },
      },
      include: {
        userRoles: {
          where: { companyId: payload.companyId, role: { deletedAt: null } },
          include: {
            role: true,
            permission: true,
          },
        },
      },
    });

    if (!user) throw new ApiError(401, "Authentication failed");

    if (user.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(req.originalUrl.split("?")[0])) {
      throw new ApiError(403, "Password change required", { code: "MUST_CHANGE_PASSWORD" });
    }

    const roles = [...new Set(user.userRoles.map((ur) => ur.role.code))];
    const permissions = user.userRoles
      .filter((ur) => ur.permission && ur.permission.code && !ur.permission.deletedAt)
      .map((ur) => ur.permission.code);

    req.auth = {
      userId: user.id,
      companyId: user.companyId,
      sessionId: session.id,
      isCompanyAdmin: Boolean(user.isCompanyAdmin),
      mustChangePassword: Boolean(user.mustChangePassword),
      roles,
      permissions,
    };

    next();
  } catch (err) {
    next(err);
  }
};

module.exports = { requireAuth };
