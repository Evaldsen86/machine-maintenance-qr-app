const { spawnSync } = require("child_process");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const request = require("supertest");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);

describe("Seed password rerun (integration)", () => {
  if (!RUN_DB_TESTS) {
    test.skip("skipped (set RUN_PHASE6A_DB_TESTS=true and configure DATABASE_URL/JWT_SECRET)", () => {});
    return;
  }

  const { app } = require("../src/app");
  const { prisma } = require("../src/lib/prisma");
  const suffix = crypto.randomBytes(4).toString("hex");
  const slug = `seed-rerun-${suffix}`;
  const email = `seed-admin-${suffix}@example.test`;
  const firstPassword = `Aa${crypto.randomBytes(8).toString("hex")}9`;
  const secondPassword = `Bb${crypto.randomBytes(8).toString("hex")}8`;

  const runSeed = (password, extra = {}) => {
    const result = spawnSync(process.execPath, [path.join(__dirname, "../src/scripts/seed.js")], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        NODE_ENV: "test",
        SEED_COMPANY_SLUG: slug,
        SEED_COMPANY_NAME: "Seed Rerun Co",
        SEED_ADMIN_EMAIL: email,
        SEED_ADMIN_PASSWORD: password,
        SEED_LEADER_PASSWORD: password,
        SEED_TECH_PASSWORD: password,
        SEED_FINANCE_PASSWORD: password,
        SEED_RESET_PASSWORDS: "",
        ...extra,
      },
      encoding: "utf8",
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).not.toContain(password);
    expect(result.status).toBe(0);
  };

  afterAll(async () => {
    const company = await prisma.company.findUnique({ where: { slug } });
    if (company) {
      const where = { companyId: company.id };
      await prisma.auditLog.deleteMany({ where });
      await prisma.authRefreshToken.deleteMany({ where });
      await prisma.authSession.deleteMany({ where });
      await prisma.userRole.deleteMany({ where });
      await prisma.user.deleteMany({ where });
      await prisma.role.deleteMany({ where });
      await prisma.company.delete({ where: { id: company.id } });
    }
    await prisma.$disconnect();
  });

  test("rerunning the seed keeps the existing password", async () => {
    runSeed(firstPassword);
    const before = await prisma.user.findFirst({ where: { email } });
    expect(before).toBeTruthy();
    expect(await bcrypt.compare(firstPassword, before.passwordHash)).toBe(true);

    runSeed(secondPassword);
    const after = await prisma.user.findFirst({ where: { email } });
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(await bcrypt.compare(firstPassword, after.passwordHash)).toBe(true);
    expect(await bcrypt.compare(secondPassword, after.passwordHash)).toBe(false);

    const kept = await request(app).post("/api/v1/auth/login").send({
      companySlug: slug,
      email,
      password: firstPassword,
    });
    expect(kept.status).toBe(200);

    const replaced = await request(app).post("/api/v1/auth/login").send({
      companySlug: slug,
      email,
      password: secondPassword,
    });
    expect(replaced.status).toBe(401);
  });
});
