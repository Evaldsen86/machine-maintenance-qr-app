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
      await prisma.$executeRawUnsafe("ALTER TABLE invoices DISABLE TRIGGER invoices_immutable");
      await prisma.$executeRawUnsafe("ALTER TABLE invoice_lines DISABLE TRIGGER invoice_lines_immutable");
      try {
        for (const model of [
          "auditLog",
          "authRefreshToken",
          "authSession",
          "automationDelivery",
          "automationExecution",
          "jobAttempt",
          "job",
          "emailOutbox",
          "notification",
          "companyNotificationSetting",
          "billingAllocation",
          "invoiceLine",
          "invoiceTimeLine",
          "invoice",
          "billableItem",
          "numberSequence",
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
          "machinePublicImage",
          "machinePublicProfile",
          "companyPublicQrSetting",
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
        await prisma.$executeRawUnsafe("ALTER TABLE invoices ENABLE TRIGGER invoices_immutable");
        await prisma.$executeRawUnsafe("ALTER TABLE invoice_lines ENABLE TRIGGER invoice_lines_immutable");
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

  const countAudits = (companyId, where = {}) => prisma.auditLog.count({ where: { companyId, ...where } });

  test("a public QR scan is audited once, and a repeat within a minute is not", async () => {
    const t = await tenant("scan");
    await api("put", "/qr-codes/settings", t.admin.jwt).send({ enabled: true, publicFields: ["name", "model"] }).expect(200);
    await api("put", `/qr-codes/machines/${t.machine.id}/profile`, t.admin.jwt)
      .send({ isPublished: true })
      .expect(200);
    const created = await api("post", "/qr-codes", t.admin.jwt).send({ machineId: t.machine.id }).expect(201);
    const token = created.body.data.publicUrl.split("/q/")[1];
    const qr = await prisma.qRCode.findFirst({ where: { companyId: t.company.id, machineId: t.machine.id, revokedAt: null } });

    await request(app).get(`/api/v1/public/qr/${token}`).expect(200);
    const scanned = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "qr_code", entityId: qr.id, action: "update" },
    });
    const publicScans = scanned.filter((row) => row.details?.public === true && row.details?.scanned === true);
    expect(publicScans).toHaveLength(1);
    expect(publicScans[0].ipAddress).toBeNull();
    expect(publicScans[0].actorUserId).toBeNull();
    const text = JSON.stringify(publicScans);
    expect(text).not.toContain(token);
    expect(text.toLowerCase()).not.toContain("cookie");

    const beforeRepeat = publicScans.length;
    await request(app).get(`/api/v1/public/qr/${token}`).expect(200);
    const afterRepeat = await prisma.auditLog.count({
      where: { companyId: t.company.id, entityType: "qr_code", entityId: qr.id, details: { path: ["public"], equals: true } },
    });
    expect(afterRepeat).toBe(beforeRepeat);

    await prisma.qRCode.update({ where: { id: qr.id }, data: { lastScannedAt: new Date(Date.now() - 120_000) } });
    await request(app).get(`/api/v1/public/qr/${token}`).expect(200);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "qr_code", entityId: qr.id, details: { path: ["public"], equals: true } },
      })
    ).toBe(beforeRepeat + 1);
  });

  test("billable sync audits inserts, updates and voids, and a second read does not", async () => {
    const t = await tenant("billable");
    const customer = await prisma.customer.create({ data: { companyId: t.company.id, name: "Fiktiv fakturakunde" } });
    const entry = await prisma.timeEntry.create({
      data: {
        companyId: t.company.id,
        userId: t.tech.id,
        customerId: customer.id,
        startTime: new Date("2026-06-15T08:00:00.000Z"),
        endTime: new Date("2026-06-15T09:00:00.000Z"),
        durationMinutes: 60,
        billableMinutes: 60,
        nonBillableMinutes: 0,
        hourlyRateInternal: 245,
        hourlyRateCustomer: 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "unbilled",
        approvedAt: new Date("2026-06-15T12:00:00.000Z"),
        description: "Fiktiv godkendt tid",
      },
    });

    const first = await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    const item = first.body.data.find((row) => row.source?.timeEntryId === entry.id || row.source?.sourceId === entry.id);
    expect(item).toBeTruthy();
    const created = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "billable_item", entityId: item.id, action: "create" },
    });
    expect(created).toHaveLength(1);

    const afterCreate = await countAudits(t.company.id, { entityType: "billable_item" });
    await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    await api("get", "/invoices", t.admin.jwt).expect(200);
    await api("get", `/billing/sources/time/${entry.id}`, t.admin.jwt).expect(200);
    expect(await countAudits(t.company.id, { entityType: "billable_item" })).toBe(afterCreate);

    await prisma.timeEntry.update({ where: { id: entry.id }, data: { hourlyRateCustomer: 900, description: "Fiktiv rettet tid" } });
    await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "billable_item", entityId: item.id, action: "update" },
      })
    ).toBe(1);
    const afterUpdate = await countAudits(t.company.id, { entityType: "billable_item" });
    await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    expect(await countAudits(t.company.id, { entityType: "billable_item" })).toBe(afterUpdate);

    await prisma.timeEntry.update({ where: { id: entry.id }, data: { billableMinutes: 0 } });
    await api("get", "/invoices", t.admin.jwt).expect(200);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "billable_item", entityId: item.id, details: { path: ["voided"], equals: true } },
      })
    ).toBe(1);
    const afterVoid = await countAudits(t.company.id, { entityType: "billable_item" });
    await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    expect(await countAudits(t.company.id, { entityType: "billable_item" })).toBe(afterVoid);

    const draftEntry = await prisma.timeEntry.create({
      data: {
        companyId: t.company.id,
        userId: t.tech.id,
        customerId: customer.id,
        startTime: new Date("2026-06-16T08:00:00.000Z"),
        endTime: new Date("2026-06-16T09:00:00.000Z"),
        durationMinutes: 60,
        billableMinutes: 60,
        nonBillableMinutes: 0,
        hourlyRateInternal: 245,
        hourlyRateCustomer: 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "unbilled",
        approvedAt: new Date("2026-06-16T12:00:00.000Z"),
        description: "Fiktiv tid til kladde",
      },
    });
    const draftList = await api("get", "/billing/uninvoiced", t.admin.jwt).expect(200);
    const draftItem = draftList.body.data.find((row) => row.source?.timeEntryId === draftEntry.id || row.source?.sourceId === draftEntry.id);
    const laterEntry = await prisma.timeEntry.create({
      data: {
        companyId: t.company.id,
        userId: t.tech.id,
        customerId: customer.id,
        startTime: new Date("2026-06-17T08:00:00.000Z"),
        endTime: new Date("2026-06-17T09:00:00.000Z"),
        durationMinutes: 30,
        billableMinutes: 30,
        nonBillableMinutes: 0,
        hourlyRateInternal: 245,
        hourlyRateCustomer: 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "unbilled",
        approvedAt: new Date("2026-06-17T12:00:00.000Z"),
        description: "Fiktiv tid før kladde",
      },
    });
    const beforeDraft = await countAudits(t.company.id, { entityType: "billable_item", action: "create" });
    const draft = await api("post", "/invoices/drafts", t.admin.jwt)
      .send({ billableItemIds: [draftItem.id], customerId: customer.id })
      .expect(201);
    expect(await countAudits(t.company.id, { entityType: "billable_item", action: "create" })).toBe(beforeDraft + 1);
    const laterItem = await prisma.billableItem.findFirst({ where: { companyId: t.company.id, timeEntryId: laterEntry.id, voidedAt: null } });
    expect(laterItem).toBeTruthy();

    const finalizeEntry = await prisma.timeEntry.create({
      data: {
        companyId: t.company.id,
        userId: t.tech.id,
        customerId: customer.id,
        startTime: new Date("2026-06-18T08:00:00.000Z"),
        endTime: new Date("2026-06-18T08:30:00.000Z"),
        durationMinutes: 30,
        billableMinutes: 30,
        nonBillableMinutes: 0,
        hourlyRateInternal: 245,
        hourlyRateCustomer: 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "unbilled",
        approvedAt: new Date("2026-06-18T12:00:00.000Z"),
        description: "Fiktiv tid før færdiggørelse",
      },
    });
    const beforeFinalize = await countAudits(t.company.id, { entityType: "billable_item", action: "create" });
    await api("post", `/invoices/${draft.body.data.id}/finalize`, t.admin.jwt).send({}).expect(200);
    expect(await countAudits(t.company.id, { entityType: "billable_item", action: "create" })).toBe(beforeFinalize + 1);
    expect(await prisma.billableItem.findFirst({ where: { companyId: t.company.id, timeEntryId: finalizeEntry.id } })).toBeTruthy();
    const invoice = await api("get", `/invoices/${draft.body.data.id}`, t.admin.jwt).expect(200);
    expect(invoice.body.data.status).toBe("finalized");
    const afterFinalizeRead = await countAudits(t.company.id, { entityType: "billable_item" });
    await api("get", `/invoices/${draft.body.data.id}`, t.admin.jwt).expect(200);
    expect(await countAudits(t.company.id, { entityType: "billable_item" })).toBe(afterFinalizeRead);
  });

  test("refresh reuse and an inactive user revoke the session with an audit row", async () => {
    const t = await tenant("session");
    const login = await request(app).post("/api/v1/auth/login").send({
      companySlug: t.company.slug,
      email: t.admin.email,
      password: t.admin.password,
    }).expect(200);
    const rotated = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: login.body.refreshToken }).expect(200);
    const refreshAudit = await prisma.auditLog.findFirst({
      where: { companyId: t.company.id, entityType: "session", actorUserId: t.admin.id, details: { path: ["reason"], equals: "refresh" } },
    });
    expect(refreshAudit).toBeTruthy();
    const session = await prisma.authSession.findFirst({ where: { id: refreshAudit.entityId, companyId: t.company.id } });
    expect(session).toBeTruthy();

    await prisma.authRefreshToken.updateMany({
      where: { sessionId: session.id, usedAt: { not: null } },
      data: { usedAt: new Date(Date.now() - 60_000) },
    });
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: login.body.refreshToken }).expect(401);
    const reuse = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "session", details: { path: ["reason"], equals: "refresh_reuse" } },
    });
    expect(reuse).toHaveLength(1);
    expect(JSON.stringify(reuse)).not.toContain(login.body.refreshToken);
    expect(JSON.stringify(reuse)).not.toContain(rotated.body.refreshToken);
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: login.body.refreshToken }).expect(401);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "session", details: { path: ["reason"], equals: "refresh_reuse" } },
      })
    ).toBe(1);

    const inactiveLogin = await request(app).post("/api/v1/auth/login").send({
      companySlug: t.company.slug,
      email: t.tech.email,
      password: t.tech.password,
    }).expect(200);
    await prisma.user.update({ where: { id: t.tech.id }, data: { status: "disabled" } });
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: inactiveLogin.body.refreshToken }).expect(401);
    const inactive = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "session", details: { path: ["reason"], equals: "user_inactive" } },
    });
    expect(inactive).toHaveLength(1);
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: inactiveLogin.body.refreshToken }).expect(401);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "session", details: { path: ["reason"], equals: "user_inactive" } },
      })
    ).toBe(1);
  });

  test("cancelEmail audits a real cancel and ignores a second cancel", async () => {
    const t = await tenant("mail");
    const { cancelEmail } = require("../src/email/emailOutboxService");
    const row = await prisma.emailOutbox.create({
      data: {
        companyId: t.company.id,
        notificationType: "time_entry_submitted",
        entityType: "time_entry",
        recipientEmail: "fiktiv@example.test",
        subject: "Fiktiv mail",
        bodyText: "Fiktiv tekst",
        idempotencyKey: `p113-${crypto.randomUUID()}`,
      },
    });
    const first = await cancelEmail(row.id, t.company.id, "withdrawn");
    expect(first.count).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "email_outbox", entityId: row.id, details: { path: ["status"], equals: "cancelled" } },
      })
    ).toBe(1);
    const second = await cancelEmail(row.id, t.company.id, "withdrawn");
    expect(second.count).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "email_outbox", entityId: row.id, details: { path: ["status"], equals: "cancelled" } },
      })
    ).toBe(1);
  });

  test("job claim, release, prune and enqueue write audits only when a row changes", async () => {
    const t = await tenant("jobs");
    const queue = require("../src/jobs/queue");
    const worker = require("../src/jobs/worker");
    const job = await queue.enqueueJob({
      companyId: t.company.id,
      type: "jobs.prune",
      idempotencyKey: `p113-claim-${crypto.randomUUID()}`,
    });
    expect(await countAudits(t.company.id, { entityType: "job", entityId: job.id })).toBe(0);

    const claimed = await queue.claimJob({ workerId: "p113", companyIds: [t.company.id] });
    expect(claimed.id).toBe(job.id);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", entityId: job.id, details: { path: ["status"], equals: "running" } },
      })
    ).toBe(1);
    expect(await queue.claimJob({ workerId: "p113-again", companyIds: [t.company.id] })).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", entityId: job.id, details: { path: ["status"], equals: "running" } },
      })
    ).toBe(1);

    expect(await queue.extendLease(claimed, 60_000)).toBe(true);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", entityId: job.id },
      })
    ).toBe(1);

    expect(await queue.releaseJob(claimed)).toBe(true);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", entityId: job.id, details: { path: ["reason"], equals: "released" } },
      })
    ).toBe(1);
    expect(await queue.releaseJob(claimed)).toBe(false);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", entityId: job.id, details: { path: ["reason"], equals: "released" } },
      })
    ).toBe(1);

    const old = await prisma.job.create({
      data: {
        companyId: t.company.id,
        type: "jobs.prune",
        idempotencyKey: `p113-old-${crypto.randomUUID()}`,
        status: "succeeded",
        finishedAt: new Date(Date.now() - 40 * 24 * 3600 * 1000),
      },
    });
    const pruned = await worker.pruneCompanyJobs(t.company.id, new Date(), job.id);
    expect(pruned.jobs).toBeGreaterThan(0);
    expect(await prisma.job.findUnique({ where: { id: old.id } })).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, action: "delete", entityType: "job", details: { path: ["prunedJobs"], gt: 0 } },
      })
    ).toBe(1);
    const beforeEmptyPrune = await countAudits(t.company.id, { action: "delete", entityType: "job" });
    const empty = await worker.pruneCompanyJobs(t.company.id, new Date(), job.id);
    expect(empty.jobs).toBe(0);
    expect(await countAudits(t.company.id, { action: "delete", entityType: "job" })).toBe(beforeEmptyPrune);

    await worker.enqueuePruneJobs(new Date(), [t.company.id]);
    const pruneJobs = await prisma.job.findMany({ where: { companyId: t.company.id, type: "jobs.prune", status: "queued" } });
    expect(pruneJobs.length).toBeGreaterThan(0);
    const pruneCreates = await prisma.auditLog.count({
      where: { companyId: t.company.id, entityType: "job", action: "create", details: { path: ["trigger"], equals: "schedule" } },
    });
    expect(pruneCreates).toBe(1);
    await worker.enqueuePruneJobs(new Date(), [t.company.id]);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", action: "create", details: { path: ["trigger"], equals: "schedule" } },
      })
    ).toBe(1);

    await prisma.emailOutbox.create({
      data: {
        companyId: t.company.id,
        notificationType: "time_entry_submitted",
        entityType: "time_entry",
        recipientEmail: "fiktiv-outbox@example.test",
        subject: "Fiktiv kø",
        bodyText: "Fiktiv",
        idempotencyKey: `p113-outbox-${crypto.randomUUID()}`,
        scheduledAt: new Date(Date.now() - 1000),
      },
    });
    await worker.enqueueOutboxJobs(new Date(), [t.company.id]);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", action: "create", details: { path: ["trigger"], equals: "outbox" } },
      })
    ).toBe(1);
    await worker.enqueueOutboxJobs(new Date(), [t.company.id]);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "job", action: "create", details: { path: ["trigger"], equals: "outbox" } },
      })
    ).toBe(1);
  });

  test("customer inserts from a task and an invoice are audited, and a known name is not", async () => {
    const t = await tenant("customers");
    const task = await api("post", "/tasks", t.admin.jwt)
      .send({ machineId: t.machine.id, title: "Fiktiv opgave med kunde", customerName: "Fiktiv opgavekunde" })
      .expect(201);
    const created = await prisma.customer.findFirst({ where: { companyId: t.company.id, name: "Fiktiv opgavekunde" } });
    expect(created).toBeTruthy();
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "customer", entityId: created.id, action: "create" },
      })
    ).toBe(1);
    await api("post", "/tasks", t.admin.jwt)
      .send({ machineId: t.machine.id, title: "Samme kunde igen", customerName: "Fiktiv opgavekunde" })
      .expect(201);
    expect(await prisma.customer.count({ where: { companyId: t.company.id, name: "Fiktiv opgavekunde" } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "customer", entityId: created.id, action: "create" },
      })
    ).toBe(1);
    await api("patch", `/tasks/${task.body.data.id}`, t.admin.jwt).send({ customerName: "Fiktiv opgavekunde" }).expect(200);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "customer", entityId: created.id, action: "create" },
      })
    ).toBe(1);

    const salePart = await api("post", "/inventory", t.admin.jwt)
      .send({ name: "Fiktivt salg", partNumber: `P113-SALE-${Date.now()}`, quantity: 3, unit: "stk", unitPrice: 20 })
      .expect(201);
    const sale = await api("post", `/inventory/${salePart.body.data.id}/consume`, t.admin.jwt)
      .send({
        quantity: 1,
        sale: { unitSalePrice: 20, partName: "Fiktivt salg", partNumber: salePart.body.data.partNumber, source: "direct" },
      })
      .expect(200);
    await api("post", "/invoices/drafts", t.admin.jwt)
      .send({ saleLineIds: [sale.body.data.saleLine.id], customerName: "Fiktiv fakturakunde ny" })
      .expect(201);
    const invoiceCreated = await prisma.customer.findFirst({ where: { companyId: t.company.id, name: "Fiktiv fakturakunde ny" } });
    expect(invoiceCreated).toBeTruthy();
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "customer", entityId: invoiceCreated.id, action: "create" },
      })
    ).toBe(1);

    const secondPart = await api("post", "/inventory", t.admin.jwt)
      .send({ name: "Fiktivt andet salg", partNumber: `P113-SALE2-${Date.now()}`, quantity: 3, unit: "stk", unitPrice: 20 })
      .expect(201);
    const secondSale = await api("post", `/inventory/${secondPart.body.data.id}/consume`, t.admin.jwt)
      .send({
        quantity: 1,
        sale: { unitSalePrice: 20, partName: "Fiktivt andet salg", partNumber: secondPart.body.data.partNumber, source: "direct" },
      })
      .expect(200);
    await api("post", "/invoices/drafts", t.admin.jwt)
      .send({ saleLineIds: [secondSale.body.data.saleLine.id], customerName: "Fiktiv fakturakunde ny" })
      .expect(201);
    expect(await prisma.customer.count({ where: { companyId: t.company.id, name: "Fiktiv fakturakunde ny" } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { companyId: t.company.id, entityType: "customer", entityId: invoiceCreated.id, action: "create" },
      })
    ).toBe(1);
  });

  test("a time-entry part change audits the stock movement, and an unchanged quantity does not", async () => {
    const t = await tenant("parts");
    const part = await api("post", "/inventory", t.admin.jwt)
      .send({ name: "Fiktiv reservedel", partNumber: `P113-PART-${Date.now()}`, quantity: 5, unit: "stk", unitPrice: 10 })
      .expect(201);
    const start = new Date(Date.now() - 3600_000).toISOString();
    const end = new Date().toISOString();
    const entry = await api("post", "/time-entries", t.tech.jwt)
      .send({
        machineId: t.machine.id,
        startTime: start,
        endTime: end,
        durationMinutes: 60,
        parts: [{ inventoryPartId: part.body.data.id, name: "Fiktiv reservedel", partNumber: part.body.data.partNumber, quantity: 2, unitPrice: 10 }],
      })
      .expect(201);
    const movementAudits = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "inventory_part", entityId: part.body.data.id },
    });
    const partAudits = movementAudits.filter((row) => row.details?.timeEntryId === entry.body.data.id);
    expect(partAudits).toHaveLength(1);
    expect(await prisma.stockMovement.count({ where: { companyId: t.company.id, inventoryPartId: part.body.data.id, sourceType: "time_entry" } })).toBe(1);

    const before = partAudits.length;
    await api("patch", `/time-entries/${entry.body.data.id}`, t.tech.jwt)
      .send({
        parts: [{ inventoryPartId: part.body.data.id, name: "Fiktiv reservedel", partNumber: part.body.data.partNumber, quantity: 2, unitPrice: 10 }],
      })
      .expect(200);
    const after = await prisma.auditLog.findMany({
      where: { companyId: t.company.id, entityType: "inventory_part", entityId: part.body.data.id },
    });
    expect(after.filter((row) => row.details?.timeEntryId === entry.body.data.id)).toHaveLength(before);
    expect(await prisma.stockMovement.count({ where: { companyId: t.company.id, inventoryPartId: part.body.data.id, sourceType: "time_entry" } })).toBe(1);
  });
});
