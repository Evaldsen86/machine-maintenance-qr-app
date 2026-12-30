const crypto = require("crypto");
const { prisma } = require("../lib/prisma");
const env = require("../config/env");
const { parseDurationMs } = require("../utils/duration");
const { ApiError } = require("../utils/apiError");

const REFRESH_TTL_MS = parseDurationMs(env.refreshExpiresIn, 14 * 86_400_000);

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const newRefreshToken = () => crypto.randomBytes(32).toString("base64url");

const clientMeta = (req) => ({
  ipAddress: req?.ip || null,
  userAgent: typeof req?.headers?.["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
});

const createSession = async ({ user, req, tx }) => {
  const client = tx || prisma;
  const refreshToken = newRefreshToken();
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  const session = await client.authSession.create({
    data: {
      companyId: user.companyId,
      userId: user.id,
      familyId: crypto.randomUUID(),
      expiresAt,
      lastUsedAt: new Date(),
      ...clientMeta(req),
    },
  });
  await client.authRefreshToken.create({
    data: {
      companyId: user.companyId,
      sessionId: session.id,
      tokenHash: hashToken(refreshToken),
    },
  });
  return { session, refreshToken, expiresAt };
};

const revokeFamily = async (familyId, reason, tx) => {
  const client = tx || prisma;
  const result = await client.authSession.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  return result.count;
};

const revokeSession = async (sessionId, reason, tx) => {
  const client = tx || prisma;
  const result = await client.authSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  return result.count;
};

const revokeUserSessions = async (userId, reason, tx) => {
  const client = tx || prisma;
  await client.authSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
};

const loadActiveSession = async (sessionId, userId, companyId) => {
  if (!sessionId) return null;
  return prisma.authSession.findFirst({
    where: {
      id: sessionId,
      userId,
      companyId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
  });
};

const loadSessionUser = async (session) => {
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    throw new ApiError(401, "Invalid or expired token");
  }
  const user = await prisma.user.findFirst({
    where: {
      id: session.userId,
      companyId: session.companyId,
      deletedAt: null,
      status: "active",
      company: { status: "active", deletedAt: null },
    },
  });
  if (!user) {
    await prisma.$transaction(async (tx) => {
      const revoked = await revokeSession(session.id, "user_inactive", tx);
      if (!revoked) return;
      const { recordAuditLog } = require("./auditLogService");
      await recordAuditLog({
        tx,
        companyId: session.companyId,
        actorUserId: session.userId,
        action: "status_change",
        entityType: "session",
        entityId: session.id,
        details: { reason: "user_inactive" },
      });
    });
    throw new ApiError(401, "Invalid or expired token");
  }
  return user;
};

const withinReuseGrace = (usedAt) =>
  Boolean(usedAt) && Date.now() - usedAt.getTime() <= env.refreshReuseGraceMs;

// A second tab can present the previous cookie before the replacement Set-Cookie lands.
// Inside the grace window that request still receives an access token and leaves the
// session alone. The shared cookie jar keeps the winner's refresh cookie.
const resumeWithinGrace = async (stored) => {
  if (!stored?.usedAt) throw new ApiError(401, "Invalid or expired token");
  if (!withinReuseGrace(stored.usedAt)) {
    await prisma.$transaction(async (tx) => {
      const revoked = await revokeFamily(stored.session.familyId, "refresh_reuse", tx);
      if (!revoked) return;
      const { recordAuditLog } = require("./auditLogService");
      await recordAuditLog({
        tx,
        companyId: stored.session.companyId,
        actorUserId: stored.session.userId,
        action: "status_change",
        entityType: "session",
        entityId: stored.session.id,
        details: { reason: "refresh_reuse" },
      });
    });
    throw new ApiError(401, "Invalid or expired token");
  }
  const user = await loadSessionUser(stored.session);
  return { user, session: stored.session, refreshToken: null, expiresAt: stored.session.expiresAt };
};

const findSessionByRefreshToken = async (refreshToken) => {
  if (!refreshToken || typeof refreshToken !== "string") return null;
  const stored = await prisma.authRefreshToken.findUnique({
    where: { tokenHash: hashToken(refreshToken) },
    include: { session: true },
  });
  return stored?.session || null;
};

const rotateRefreshToken = async ({ refreshToken, req }) => {
  if (!refreshToken || typeof refreshToken !== "string") {
    throw new ApiError(401, "Invalid or expired token");
  }
  const tokenHash = hashToken(refreshToken);
  const stored = await prisma.authRefreshToken.findUnique({
    where: { tokenHash },
    include: { session: true },
  });
  if (!stored) throw new ApiError(401, "Invalid or expired token");

  if (stored.usedAt) return resumeWithinGrace(stored);

  const session = stored.session;
  const user = await loadSessionUser(session);

  const nextToken = newRefreshToken();
  const rotated = await prisma.$transaction(async (tx) => {
    const marked = await tx.authRefreshToken.updateMany({
      where: { id: stored.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (marked.count !== 1) return false;
    await tx.authRefreshToken.create({
      data: {
        companyId: session.companyId,
        sessionId: session.id,
        tokenHash: hashToken(nextToken),
      },
    });
    await tx.authSession.update({
      where: { id: session.id },
      data: { lastUsedAt: new Date(), ...clientMeta(req) },
    });
    const { recordAuditLog } = require("./auditLogService");
    await recordAuditLog({
      tx,
      companyId: session.companyId,
      actorUserId: session.userId,
      action: "update",
      entityType: "session",
      entityId: session.id,
      details: { reason: "refresh" },
      ...clientMeta(req),
    });
    return true;
  });

  if (!rotated) {
    const current = await prisma.authRefreshToken.findUnique({
      where: { id: stored.id },
      include: { session: true },
    });
    if (!current) throw new ApiError(401, "Invalid or expired token");
    return resumeWithinGrace(current);
  }

  return { user, session, refreshToken: nextToken, expiresAt: session.expiresAt };
};

module.exports = {
  hashToken,
  createSession,
  rotateRefreshToken,
  findSessionByRefreshToken,
  revokeSession,
  revokeFamily,
  revokeUserSessions,
  loadActiveSession,
  REFRESH_TTL_MS,
};
