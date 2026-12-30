// Local demo data for the automation reminders: one forgotten timer and one
// time entry that has waited for approval. Never runs in production.
const env = require("../config/env");
const { prisma } = require("../lib/prisma");

const HOUR = 3600 * 1000;
const ago = (h) => new Date(Date.now() - h * HOUR);

const run = async () => {
  const host = new URL(env.databaseUrl).hostname;
  if (env.nodeEnv === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host)) {
    throw new Error("demo:reminders only runs against a local development database.");
  }
  const company = await prisma.company.findUnique({ where: { slug: process.env.SEED_COMPANY_SLUG || "default-company" } });
  const tech = company && (await prisma.user.findFirst({ where: { companyId: company.id, email: (process.env.SEED_TECH_EMAIL || "tech@maskiina.local").toLowerCase() } }));
  if (!tech) throw new Error("Run npm run seed:v1 first.");
  const base = { companyId: company.id, userId: tech.id };

  await prisma.$transaction(async (tx) => {
    // Retire the previous demo timer so the technician has a single active one.
    await tx.timeEntry.updateMany({ where: { ...base, status: "active", metadata: { path: ["reminderDemo"], equals: true } }, data: { status: "archived", approvalStatus: "draft", archivedAt: new Date(), endTime: new Date() } });
    if (await tx.timeEntry.count({ where: { ...base, approvalStatus: "running", deletedAt: null } })) throw new Error("The technician already has an active timer.");
    await tx.timeEntry.create({ data: { ...base, description: "DEMO glemt timer", startTime: ago(14), status: "active", approvalStatus: "running", metadata: { reminderDemo: true } } });
    await tx.timeEntry.create({
      data: { ...base, description: "DEMO afventer godkendelse", startTime: ago(80), endTime: ago(76), durationMinutes: 240, billableMinutes: 240, status: "submitted", approvalStatus: "submitted", submittedAt: ago(72), metadata: { reminderDemo: true } },
    });
  });
  console.log("Created a timer running for 14 hours and a time entry waiting 72 hours for approval.");
};

run()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
