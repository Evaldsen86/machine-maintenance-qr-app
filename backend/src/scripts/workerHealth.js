// Compose healthcheck: a worker is healthy when it has written a recent heartbeat.
require("../config/env");
const { prisma } = require("../lib/prisma");

const maxAgeMs = Number(process.env.WORKER_HEALTH_MAX_AGE_MS || 120000);

const run = async () => {
  const cutoff = new Date(Date.now() - maxAgeMs);
  const recent = await prisma.workerHeartbeat.findFirst({
    where: { lastSeenAt: { gte: cutoff } },
    select: { id: true },
  });
  await prisma.$disconnect();
  if (!recent) {
    console.error("No recent worker heartbeat.");
    process.exit(1);
  }
};

run().catch(async (err) => {
  console.error("Worker healthcheck failed:", err.message);
  try {
    await prisma.$disconnect();
  } catch {
    // ignore disconnect errors during a failed healthcheck
  }
  process.exit(1);
});
