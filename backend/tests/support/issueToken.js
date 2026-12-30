const crypto = require("crypto");
const { prisma } = require("../../src/lib/prisma");
const { signAccessToken } = require("../../src/utils/jwt");

const issueTestAccessToken = async (user) => {
  const session = await prisma.authSession.create({
    data: {
      companyId: user.companyId,
      userId: user.id,
      familyId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 14 * 86_400_000),
    },
  });
  return signAccessToken(user, session.id);
};

module.exports = { issueTestAccessToken };
