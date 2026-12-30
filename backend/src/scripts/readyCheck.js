// Used by Compose if wget is unavailable; the HTTP /ready endpoint is preferred.
require("../config/env");
const { prisma } = require("../lib/prisma");

prisma
  .$queryRaw`SELECT 1`
  .then(() => prisma.$disconnect())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err.message);
    try {
      await prisma.$disconnect();
    } catch {
      // ignore
    }
    process.exit(1);
  });
