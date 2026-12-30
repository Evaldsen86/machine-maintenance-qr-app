const request = require("supertest");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

const SECRET_SNIPPETS = ["password", "refresh", "Bearer ", "qrToken", "publicToken"];

describeDb("Audit coverage API (integration)", () => {
  let app;
  let prisma;
  let sign;
  const companies = [];

  const api = (method, path, token) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const addUser = async (companyId, roleCode, extra = {}) => {
    const password = extra.password || "FictionalPass-113!";
    const user = await prisma.user.create({
      data: {
        companyId,
        email: extra.email || `${crypto.randomUUID()}@example.test`,
        fullName: extra.fullName || "Test User",
        passwordHash: await bcrypt.hash(password, 4),
        isCompanyAdmin: Boolean(extra.isCompanyAdmin),
      },
    });
    if (roleCode) {
      const role = await prisma.role.upsert({
        where: { companyId_code: { companyId, code: roleCode } },
        update: {},
        create: { companyId, code: roleCode, name: roleCode },
      });
      await prisma.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    }
    return { ...user, password, jwt: await sign(user) };
  };

  const tenant = async (label) => {
    const company = await prisma.company.create({
      data: { name: `Audit ${label}`, slug: `aud-${crypto.randomUUID()}` },
    });
    companies.push(company.id);
    const admin = await addUser(company.id, "admin", { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const tech = await addUser(company.id, "technician", { fullName: `Tech ${label}` });
    const machine = await prisma.machine.create({
      data: { companyId: company.id, name: `Machine ${label}`, model: "M", serialNumber: `SN-${crypto.randomUUID()}` },
    });
    return { company, admin, tech, machine };
  };

  const detailsText = (rows) => JSON.stringify(rows.map((row) => row.details));

  beforeAll(async () => {
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    ({ issueTestAccessToken: sign } = require("./support/issueToken"));
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companies.length) {
      const where = { companyId: { in: companies } };
      await prisma.$executeRawUnsafe(`ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS p113_audit_fail`);
      await prisma.$executeRawUnsafe("ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only");
      try {
        for (const model of [
          "auditLog",
          "authRefreshToken",
          "authSession",
          "emailOutbox",
          "notification",
          "companyNotificationSetting",
          "inventorySaleLine",
          "stockMovement",
          "inventoryReservation",
          "inventoryPart",
          "rateCard",
          "timeEntryPart",
          "timeEntry",
          "taskAssignee",
          "task",
          "workOrder",
          "project",
          "customer",
          "qRCode",
          "machineEquipment",
          "machine",
          "userRole",
          "role",
          "user",
        ]) {
          await prisma[model].deleteMany({ where });
        }
        await prisma.company.deleteMany({ where: { id: { in: companies } } });
      } finally {
        await prisma.$executeRawUnsafe("ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only");
      }
    }
    await prisma.$disconnect();
  });

  test("representative writes from each major area create an audit row", async () => {
    const t = await tenant("writes");
    const customer = await api("post", "/customers", t.admin.jwt).send({ name: "Fiktiv kunde P113" }).expect(201);
    const machine = await api("post", "/machines", t.admin.jwt)
      .send({ name: "Fiktiv maskine P113", model: "X", serialNumber: `P113-${Date.now()}` })
      .expect(201);
    const task = await api("post", "/tasks", t.admin.jwt)
      .send({ machineId: machine.body.data.id, title: "Fiktiv opgave P113" })
      .expect(201);
    const start = new Date(Date.now() - 3600_000).toISOString();
    const end = new Date().toISOString();
    const entry = await api("post", "/time-entries", t.tech.jwt)
      .send({
        machineId: machine.body.data.id,
        taskId: task.body.data.id,
        startTime: start,
        endTime: end,
        durationMinutes: 60,
      })
      .expect(201);
    await api("post", `/time-entries/${entry.body.data.id}/submit`, t.tech.jwt).expect(200);
    await api("post", "/rates", t.admin.jwt)
      .send({ kind: "cost", userId: t.tech.id, hourlyRate: 210, validFrom: "2020-01-01T00:00:00.000Z" })
      .expect(201);
    await api("post", `/time-entries/${entry.body.data.id}/approve`, t.admin.jwt).send({}).expect(200);
    await api("post", "/inventory", t.admin.jwt)
      .send({ name: "Fiktiv del", partNumber: `P113-${Date.now()}`, quantity: 4, unit: "stk" })
      .expect(201);
    await api("post", "/roles", t.admin.jwt).send({ code: "p113_role", name: "P113 rolle" }).expect(201);
    await api("put", "/notification-settings/time_entry_submitted", t.admin.jwt)
      .send({ enabled: false, recipientConfig: { userIds: [], roleCodes: [], externalEmails: [] } })
      .expect(200);

    const logs = await prisma.auditLog.findMany({ where: { companyId: t.company.id } });
    const has = (entityType, entityId) => logs.some((row) => row.entityType === entityType && (!entityId || row.entityId === entityId));
    expect(has("customer", customer.body.data.id)).toBe(true);
    expect(has("machine", machine.body.data.id)).toBe(true);
    expect(has("task", task.body.data.id)).toBe(true);
    expect(logs.some((row) => row.entityType === "time_entry" && row.action === "approve")).toBe(true);
    expect(logs.some((row) => row.entityType === "inventory_part")).toBe(true);
    expect(logs.some((row) => row.entityType === "role")).toBe(true);
    expect(logs.some((row) => row.entityType === "company_notification_setting")).toBe(true);
  });

  test("a refused write does not leave a success audit row", async () => {
    const t = await tenant("refuse");
    const before = await prisma.auditLog.count({ where: { companyId: t.company.id, entityType: "customer" } });
    await api("post", "/customers", t.tech.jwt).send({ name: "Må ikke oprettes" }).expect(403);
    const after = await prisma.auditLog.count({ where: { companyId: t.company.id, entityType: "customer" } });
    expect(after).toBe(before);
    await api("patch", `/customers/${crypto.randomUUID()}`, t.admin.jwt).send({ name: "Mangler" }).expect(404);
    expect(await prisma.auditLog.count({ where: { companyId: t.company.id, entityType: "customer" } })).toBe(before);
  });

  test("audit failure rolls back the business write", async () => {
    const t = await tenant("rollback");
    await prisma.$executeRawUnsafe(
      `ALTER TABLE audit_logs ADD CONSTRAINT p113_audit_fail CHECK (entity_type <> 'customer' OR company_id <> '${t.company.id}'::uuid)`
    );
    try {
      const res = await api("post", "/customers", t.admin.jwt).send({ name: "Rulles tilbage" });
      expect(res.status).toBeGreaterThanOrEqual(400);
      const leftover = await prisma.customer.findFirst({ where: { companyId: t.company.id, name: "Rulles tilbage" } });
      expect(leftover).toBeNull();
      expect(await prisma.auditLog.count({ where: { companyId: t.company.id, entityType: "customer" } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS p113_audit_fail`);
    }
  });

  test("login success, login failure and logout are audited without secrets", async () => {
    const t = await tenant("auth");
    const failed = await request(app).post("/api/v1/auth/login").send({
      companySlug: t.company.slug,
      email: t.admin.email,
      password: "wrong-password-value",
    });
    expect(failed.status).toBe(401);
    const ok = await request(app).post("/api/v1/auth/login").send({
      companySlug: t.company.slug,
      email: t.admin.email,
      password: t.admin.password,
    });
    expect(ok.status).toBe(200);
    await request(app).post("/api/v1/auth/logout").set("Authorization", `Bearer ${ok.body.token}`).expect(200);
    const logs = await prisma.auditLog.findMany({ where: { companyId: t.company.id, action: { in: ["login", "logout"] } } });
    expect(logs.some((row) => row.action === "login" && row.details?.success === false)).toBe(true);
    expect(logs.some((row) => row.action === "login" && row.details?.success === true)).toBe(true);
    expect(logs.some((row) => row.action === "logout")).toBe(true);
    const text = detailsText(logs) + JSON.stringify(ok.body);
    expect(text).not.toContain(t.admin.password);
    expect(text).not.toContain("wrong-password-value");
    expect(JSON.stringify(logs)).not.toContain(ok.body.refreshToken);
    expect(JSON.stringify(logs)).not.toContain(ok.body.token);
  });

  test("audit API is read-only, admin-only and company-scoped", async () => {
    const a = await tenant("api-a");
    const b = await tenant("api-b");
    const created = await api("post", "/customers", a.admin.jwt).send({ name: "Kun A" }).expect(201);
    await api("post", "/customers", b.admin.jwt).send({ name: "Kun B" }).expect(201);

    const listed = await api("get", "/audit-logs?entityType=customer", a.admin.jwt).expect(200);
    expect(listed.body.data.items.every((row) => row.companyId === a.company.id)).toBe(true);
    expect(listed.body.data.items.some((row) => row.entityId === created.body.data.id)).toBe(true);
    expect(listed.body.data.items.some((row) => row.details && JSON.stringify(row.details).includes("Kun B"))).toBe(false);

    await api("get", "/audit-logs", a.tech.jwt).expect(403);
    await api("post", "/audit-logs", a.admin.jwt).send({ action: "create" }).expect(405);
    await api("patch", "/audit-logs", a.admin.jwt).send({ action: "update" }).expect(405);
    await api("delete", "/audit-logs", a.admin.jwt).expect(405);

    const filtered = await api(
      "get",
      `/audit-logs?action=create&entityType=customer&entityId=${created.body.data.id}&actorUserId=${a.admin.id}`,
      a.admin.jwt
    ).expect(200);
    expect(filtered.body.data.items.length).toBeGreaterThan(0);
    expect(filtered.body.data.items.every((row) => row.action === "create" && row.entityType === "customer")).toBe(true);
  });

  test("stored audit details do not contain passwords or tokens", async () => {
    const t = await tenant("secrets");
    const created = await api("post", "/users", t.admin.jwt)
      .send({
        fullName: "Fiktiv bruger",
        email: `p113-${crypto.randomUUID()}@example.test`,
        password: "TemporaryPass-113!",
        roleCodes: ["technician"],
      })
      .expect(201);
    await api("post", `/users/${created.body.data.id}/reset-password`, t.admin.jwt)
      .send({ temporaryPassword: "ResetPassword-113!" })
      .expect(200);
    const logs = await prisma.auditLog.findMany({ where: { companyId: t.company.id } });
    const text = JSON.stringify(logs);
    expect(text).not.toContain("TemporaryPass-113!");
    expect(text).not.toContain("ResetPassword-113!");
    expect(text).not.toContain(t.admin.password);
    for (const snippet of SECRET_SNIPPETS) {
      expect(detailsText(logs).toLowerCase()).not.toContain(snippet.toLowerCase());
    }
  });
});
