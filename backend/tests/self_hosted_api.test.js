const request = require("supertest");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);

const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("self-hosted health endpoints", () => {
  const { app } = require("../src/app");
  const { prisma } = require("../src/lib/prisma");

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test("liveness stays available", async () => {
    const res = await request(app).get("/api/v1/health");
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("readiness checks the database and migrations", async () => {
    const res = await request(app).get("/api/v1/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { database: "ok" } });
  });
});
