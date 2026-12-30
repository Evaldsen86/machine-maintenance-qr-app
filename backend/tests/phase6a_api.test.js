const request = require("supertest");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL) &&
  Boolean(process.env.JWT_SECRET);

describe("Phase 6A Prisma API (integration)", () => {
  if (!RUN_DB_TESTS) {
    test.skip("skipped (set RUN_PHASE6A_DB_TESTS=true and configure DATABASE_URL/JWT_SECRET)", () => {
    });
    return;
  }

  const { app } = require("../src/app");
  const { prisma } = require("../src/lib/prisma");

  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@maskiina.local").toLowerCase();
  const adminPassword = require("./support/seedCredentials").password;

  let token;
  let machineId;
  let qrToken;

  beforeAll(async () => {
    await prisma.$connect();

    // Seed initial company + admin (idempotent).
    require("./support/seedCredentials").runSeed();

    const loginRes = await request(app).post("/api/v1/auth/login").send({
      companySlug: process.env.SEED_COMPANY_SLUG || "default-company",
      email: adminEmail,
      password: adminPassword,
    });

    token = loginRes.body?.token;
    expect(token).toBeTruthy();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test("Reject write without auth", async () => {
    const res = await request(app)
      .post("/api/v1/machines")
      .send({
        name: "NoAuth Machine",
        model: "Test Model",
        serialNumber: "NOAUTH-1",
        specifications: { foo: "bar" },
      });

    expect(res.status).toBe(401);
  });

  test("Admin can create/read/update/soft-delete machines (tenant scoped)", async () => {
    const createRes = await request(app)
      .post("/api/v1/machines")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "Test Machine",
        model: "Test Model",
        serialNumber: "TEST-PRISMA-" + Date.now(),
        specifications: { engine: "V8" },
        status: "active",
      });

    expect(createRes.status).toBe(201);
    machineId = createRes.body?.data?.id;
    expect(machineId).toBeTruthy();

    const readRes = await request(app)
      .get(`/api/v1/machines/${machineId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(readRes.status).toBe(200);

    const updateRes = await request(app)
      .patch(`/api/v1/machines/${machineId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ description: "Updated description" });
    expect(updateRes.status).toBe(200);

    const deleteRes = await request(app)
      .delete(`/api/v1/machines/${machineId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(deleteRes.status).toBe(204);

    const readAfterDelete = await request(app)
      .get(`/api/v1/machines/${machineId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(readAfterDelete.status).toBe(404);
  });

  test("QR lookup works through API", async () => {
    const machineCreateRes = await request(app)
      .post("/api/v1/machines")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "QR Machine",
        model: "Test Model",
        serialNumber: "QR-PRISMA-" + Date.now(),
        specifications: { engine: "V8" },
        status: "active",
      });

    expect(machineCreateRes.status).toBe(201);
    machineId = machineCreateRes.body?.data?.id;

    const createRes = await request(app)
      .post("/api/v1/qr-codes")
      .set("Authorization", `Bearer ${token}`)
      .send({ machineId });
    expect(createRes.status).toBe(201);
    qrToken = createRes.body.data.publicUrl.split("/q/")[1];

    const validateRes = await request(app)
      .post("/api/v1/qr-codes/validate")
      .set("Authorization", `Bearer ${token}`)
      .send({ qrToken });

    expect(validateRes.status).toBe(200);
    expect(validateRes.body?.data?.machine?.id).toBe(machineId);
  });
});

