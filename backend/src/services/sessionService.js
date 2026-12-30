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
  await client.authSession.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
};

const revokeSession = async (sessionId, reason, tx) => {
  const client = tx || prisma;
  await client.authSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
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

  const session = stored.session;
  if (stored.usedAt) {
    // Parallel tabs can present the previous cookie before Set-Cookie lands.
    // A reuse outside that short window still revokes the whole family.
    if (Date.now() - stored.usedAt.getTime() > env.refreshReuseGraceMs) {
      await revokeFamily(session.familyId, "refresh_reuse");
    }
    throw new ApiError(401, "Invalid or expired token");
  }
  if (session.revokedAt || session.expiresAt <= new Date()) {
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
    await revokeSession(session.id, "user_inactive");
    throw new ApiError(401, "Invalid or expired token");
  }

  const nextToken = newRefreshToken();
  await prisma.$transaction(async (tx) => {
    const marked = await tx.authRefreshToken.updateMany({
      where: { id: stored.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (marked.count !== 1) {
      await revokeFamily(session.familyId, "refresh_reuse", tx);
      throw new ApiError(401, "Invalid or expired token");
    }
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
  });

  return { user, session, refreshToken: nextToken, expiresAt: session.expiresAt };
};

module.exports = {
  hashToken,
  createSession,
  rotateRefreshToken,
  revokeSession,
  revokeFamily,
  revokeUserSessions,
  loadActiveSession,
  REFRESH_TTL_MS,
};
