const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Machines and equipment API (integration)", () => {
  let app;
  let prisma;
  let sign;
  let A;
  let B;
  const companies = [];

  const api = (method, path, token) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const addUser = async (companyId, roleCode, extra = {}) => {
    const user = await prisma.user.create({
      data: { companyId, email: `${crypto.randomUUID()}@example.test`, fullName: "Test User", passwordHash: "x", ...extra },
    });
    if (roleCode) {
      const role = await prisma.role.create({ data: { companyId, code: roleCode, name: roleCode } });
      await prisma.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    }
    return { ...user, jwt: await sign(user) };
  };

  const tenant = async (label) => {
    const company = await prisma.company.create({ data: { name: `Machines ${label}`, slug: `mc-${crypto.randomUUID()}` } });
    companies.push(company.id);
    const admin = await addUser(company.id, null, { isCompanyAdmin: true });
    const tech = await addUser(company.id, "technician");
    return { company, admin, tech };
  };

  beforeAll(async () => {
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    ({ issueTestAccessToken: sign } = require("./support/issueToken"));
    A = await tenant("A");
    B = await tenant("B");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companies.length) {
      const where = { companyId: { in: companies } };
      for (const model of [
        "auditLog",
        "authRefreshToken",
        "authSession",
        "machinePublicImage",
        "machinePublicProfile",
        "companyPublicQrSetting",
        "machineEquipment",
        "qRCode",
        "machine",
        "userRole",
        "role",
        "user",
      ]) {
        await prisma[model].deleteMany({ where });
      }
      await prisma.company.deleteMany({ where: { id: { in: companies } } });
    }
    await prisma.$disconnect();
  });

  test("admin can create, search, edit equipment and keep it after reload", async () => {
    const serial = `EQ-${Date.now()}`;
    const created = await api("post", "/machines", A.admin.jwt)
      .send({
        name: "Kranvogn A",
        model: "FH16",
        brand: "Volvo",
        serialNumber: serial,
        locationName: "Nuuk",
        equipment: [
          {
            type: "crane",
            brand: "Hiab",
            model: "X-HiPro",
            serialNumber: "CR-1",
            year: "2022",
            specifications: { reach: "18 m" },
          },
        ],
      })
      .expect(201);

    expect(created.body.data.equipment).toHaveLength(1);
    expect(created.body.data.equipment[0].model).toBe("X-HiPro");
    expect(created.body.data.publicUrl).toMatch(/\/q\/[A-Za-z0-9_-]{43}$/);
    const machineId = created.body.data.id;
    const token = created.body.data.publicUrl.split("/q/")[1];

    const listed = await api("get", `/machines?q=${encodeURIComponent("Kranvogn")}`, A.admin.jwt).expect(200);
    expect(listed.body.data.some((m) => m.id === machineId)).toBe(true);

    const patched = await api("patch", `/machines/${machineId}`, A.admin.jwt)
      .send({
        name: "Kranvogn A2",
        equipment: [
          {
            id: created.body.data.equipment[0].id,
            type: "crane",
            brand: "Hiab",
            model: "X-HiPro 232",
            serialNumber: "CR-1",
            year: "2022",
            specifications: { reach: "20 m" },
          },
          { type: "winch", model: "Sepson", specifications: { pullingForce: "8 t" } },
        ],
      })
      .expect(200);
    expect(patched.body.data.name).toBe("Kranvogn A2");
    expect(patched.body.data.equipment.map((e) => e.model).sort()).toEqual(["Sepson", "X-HiPro 232"]);

    const reloaded = await api("get", `/machines/${machineId}`, A.admin.jwt).expect(200);
    expect(reloaded.body.data.name).toBe("Kranvogn A2");
    expect(reloaded.body.data.equipment).toHaveLength(2);

    const publicRes = await request(app).get(`/api/v1/public/qr/${token}`);
    expect([200, 404]).toContain(publicRes.status);

    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: true, publicFields: ["name", "model"] }).expect(200);
    await api("put", `/qr-codes/machines/${machineId}/profile`, A.admin.jwt)
      .send({
        isPublished: true,
        category: "Lastbil",
        year: 2022,
        identificationNumbers: {},
        specifications: {},
        equipment: [],
      })
      .expect(200);
    const opened = await request(app).get(`/api/v1/public/qr/${token}`).expect(200);
    expect(opened.body.data.name || opened.body.data.model).toBeTruthy();
  });

  test("technician can read machines but cannot change them", async () => {
    const created = await api("post", "/machines", A.admin.jwt)
      .send({ name: "Tekniker bil", model: "M", serialNumber: `TECH-${Date.now()}` })
      .expect(201);
    await api("get", `/machines/${created.body.data.id}`, A.tech.jwt).expect(200);
    await api("patch", `/machines/${created.body.data.id}`, A.tech.jwt).send({ name: "Nope" }).expect(403);
  });

  test("another company cannot read or change machines or equipment", async () => {
    const created = await api("post", "/machines", A.admin.jwt)
      .send({
        name: "Isoleret",
        model: "M",
        serialNumber: `ISO-${Date.now()}`,
        equipment: [{ type: "truck", model: "Secret model" }],
      })
      .expect(201);
    const machineId = created.body.data.id;

    const listB = await api("get", "/machines", B.admin.jwt).expect(200);
    expect(listB.body.data.some((m) => m.id === machineId)).toBe(false);
    expect(JSON.stringify(listB.body)).not.toContain("Secret model");

    await api("get", `/machines/${machineId}`, B.admin.jwt).expect(404);
    await api("patch", `/machines/${machineId}`, B.admin.jwt)
      .send({ name: "Hacked", equipment: [{ type: "truck", model: "Hacked" }] })
      .expect(404);
    await api("delete", `/machines/${machineId}`, B.admin.jwt).expect(404);

    const still = await api("get", `/machines/${machineId}`, A.admin.jwt).expect(200);
    expect(still.body.data.name).toBe("Isoleret");
    expect(still.body.data.equipment[0].model).toBe("Secret model");
  });

  test("GET issues a QR code only when the machine has never had one", async () => {
    const machine = await prisma.machine.create({
      data: {
        companyId: A.company.id,
        name: "Uden kode",
        model: "M",
        serialNumber: `NOQR-${Date.now()}`,
      },
    });

    const first = await api("get", `/machines/${machine.id}`, A.admin.jwt).expect(200);
    expect(first.body.data.publicUrl).toMatch(/\/q\/[A-Za-z0-9_-]{43}$/);
    const issued = await prisma.qRCode.count({ where: { machineId: machine.id } });
    expect(issued).toBe(1);

    const again = await api("get", `/machines/${machine.id}`, A.admin.jwt).expect(200);
    expect(again.body.data.publicUrl).toBe(first.body.data.publicUrl);
    expect(await prisma.qRCode.count({ where: { machineId: machine.id } })).toBe(1);
  });

  test("GET does not replace a revoked or expired QR code", async () => {
    const created = await api("post", "/machines", A.admin.jwt)
      .send({ name: "Spærret kode", model: "M", serialNumber: `REV-${Date.now()}` })
      .expect(201);
    const machineId = created.body.data.id;
    const originalUrl = created.body.data.publicUrl;
    const codes = await api("get", `/qr-codes?machineId=${machineId}`, A.admin.jwt).expect(200);
    const active = codes.body.data.find((row) => row.status === "active");
    await api("post", `/qr-codes/${active.id}/revoke`, A.admin.jwt).expect(200);

    const afterRevoke = await api("get", `/machines/${machineId}`, A.admin.jwt).expect(200);
    expect(afterRevoke.body.data.publicUrl).toBeNull();
    expect(await prisma.qRCode.count({ where: { machineId } })).toBe(1);
    const revokedToken = originalUrl.split("/q/")[1];
    await request(app).get(`/api/v1/public/qr/${revokedToken}`).expect(404);

    const replacement = await api("post", "/qr-codes", A.admin.jwt).send({ machineId }).expect(201);
    expect(replacement.body.data.publicUrl).toMatch(/\/q\/[A-Za-z0-9_-]{43}$/);
    expect(replacement.body.data.publicUrl).not.toBe(originalUrl);

    const timed = await api("post", "/machines", A.admin.jwt)
      .send({ name: "Udløbet kode", model: "M", serialNumber: `EXP-${Date.now()}` })
      .expect(201);
    const timedId = timed.body.data.id;
    await prisma.qRCode.updateMany({
      where: { machineId: timedId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const afterExpiry = await api("get", `/machines/${timedId}`, A.admin.jwt).expect(200);
    expect(afterExpiry.body.data.publicUrl).toBeNull();
    expect(await prisma.qRCode.count({ where: { machineId: timedId } })).toBe(1);
  });
});
