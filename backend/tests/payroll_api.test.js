const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Payroll API (integration)", () => {
  let app;
  let prisma;
  let sign;
  let A;
  let B;
  const companies = [];

  const api = (method, path, token) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const addUser = async (companyId, role, extra = {}) => {
    const user = await prisma.user.create({
      data: {
        companyId,
        email: `${crypto.randomUUID()}@example.test`,
        fullName: extra.fullName || "Test User",
        passwordHash: "x",
        isCompanyAdmin: Boolean(extra.isCompanyAdmin),
      },
    });
    if (role) {
      await prisma.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    }
    return { ...user, jwt: await sign(user) };
  };

  const tenant = async (label) => {
    const company = await prisma.company.create({
      data: { name: `Payroll ${label}`, slug: `payroll-${crypto.randomUUID()}`, timezone: "UTC" },
    });
    companies.push(company.id);
    const leaderRole = await prisma.role.create({ data: { companyId: company.id, code: "leader", name: "leader" } });
    const financeRole = await prisma.role.create({ data: { companyId: company.id, code: "finance", name: "finance" } });
    const techRole = await prisma.role.create({ data: { companyId: company.id, code: "technician", name: "technician" } });
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const leader = await addUser(company.id, leaderRole, { fullName: `Leader ${label}` });
    const finance = await addUser(company.id, financeRole, { fullName: `Finance ${label}` });
    const tech = await addUser(company.id, techRole, { fullName: `Tech ${label}` });
    return { company, admin, leader, finance, tech };
  };

  const approvedEntry = async (tenantRow, extra = {}) => {
    const start = extra.startTime || new Date("2026-06-15T08:00:00.000Z");
    const minutes = extra.durationMinutes ?? 90;
    return prisma.timeEntry.create({
      data: {
        companyId: tenantRow.company.id,
        userId: extra.userId || tenantRow.tech.id,
        startTime: start,
        endTime: extra.endTime || new Date(start.getTime() + minutes * 60000),
        durationMinutes: minutes,
        billableMinutes: extra.billableMinutes ?? minutes,
        nonBillableMinutes: 0,
        hourlyRateInternal: extra.hourlyRateInternal ?? 245,
        hourlyRateCustomer: extra.hourlyRateCustomer ?? 800,
        status: extra.status || "approved",
        approvalStatus: "approved",
        payrollStatus: extra.payrollStatus || "eligible",
        billingStatus: extra.billingStatus || "unbilled",
        approvedAt: new Date("2026-06-15T12:00:00.000Z"),
        description: extra.description || "Fiktiv godkendt tid",
      },
    });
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
      await prisma.$executeRawUnsafe('ALTER TABLE payroll_export_lines DISABLE TRIGGER payroll_export_lines_immutable');
      await prisma.$executeRawUnsafe('ALTER TABLE payroll_exports DISABLE TRIGGER payroll_exports_immutable');
      try {
        for (const model of [
          "auditLog",
          "authRefreshToken",
          "authSession",
          "payrollExportLine",
          "financialAdjustment",
          "payrollExport",
          "payrollPeriod",
          "timeEntry",
          "userRole",
          "role",
          "user",
        ]) {
          await prisma[model].deleteMany({ where });
        }
        await prisma.company.deleteMany({ where: { id: { in: companies } } });
      } finally {
        await prisma.$executeRawUnsafe('ALTER TABLE payroll_export_lines ENABLE TRIGGER payroll_export_lines_immutable');
        await prisma.$executeRawUnsafe('ALTER TABLE payroll_exports ENABLE TRIGGER payroll_exports_immutable');
      }
    }
    await prisma.$disconnect();
  });

  test("draft lines reserve an approved entry and totals use stored approved minutes", async () => {
    const entry = await approvedEntry(A, { durationMinutes: 90, hourlyRateInternal: 245 });
    const period = await api("post", "/payroll-periods", A.finance.jwt).send({
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
    });
    expect(period.status).toBe(201);

    const candidates = await api(
      "get",
      `/time-entries/payroll-candidates?payrollPeriodId=${period.body.data.id}`,
      A.finance.jwt
    );
    expect(candidates.status).toBe(200);
    expect(candidates.body.data.map((row) => row.id)).toContain(entry.id);
    expect(candidates.body.data.find((row) => row.id === entry.id).approvedMinutes).toBe(90);
    expect(Number(candidates.body.data.find((row) => row.id === entry.id).hourlyRateInternal)).toBe(245);

    const draft = await api("post", "/payroll-exports", A.finance.jwt).send({ payrollPeriodId: period.body.data.id });
    expect(draft.status).toBe(201);

    const added = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(added.status).toBe(200);
    expect(added.body.data.totalMinutes).toBe(90);
    expect(Number(added.body.data.totalAmount)).toBe(367.5);
    expect(added.body.data.lines[0].minutes).toBe(90);

    const reserved = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(reserved.payrollStatus).toBe("eligible");
    expect(reserved.billingStatus).toBe("unbilled");

    const again = await api(
      "get",
      `/time-entries/payroll-candidates?payrollPeriodId=${period.body.data.id}`,
      A.finance.jwt
    );
    expect(again.body.data.map((row) => row.id)).not.toContain(entry.id);
  });

  test("removing a draft line releases the reservation", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-07-02T08:00:00.000Z"),
      durationMinutes: 60,
      hourlyRateInternal: 200,
    });
    const period = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-07-01",
      periodEnd: "2026-07-31",
    });
    expect(period.status).toBe(201);
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: period.body.data.id });
    const added = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(added.status).toBe(200);
    const lineId = added.body.data.lines[0].id;

    const removed = await api("delete", `/payroll-exports/${draft.body.data.id}/lines/${lineId}`, A.admin.jwt);
    expect(removed.status).toBe(200);
    expect(removed.body.data.totalMinutes).toBe(0);
    expect(removed.body.data.lines).toHaveLength(0);

    const candidates = await api(
      "get",
      `/time-entries/payroll-candidates?payrollPeriodId=${period.body.data.id}`,
      A.admin.jwt
    );
    expect(candidates.body.data.map((row) => row.id)).toContain(entry.id);

    const readded = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(readded.status).toBe(200);
    expect(readded.body.data.totalMinutes).toBe(60);
  });

  test("finalize marks payroll exported, keeps billing independent, and blocks a second export", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-08-04T08:00:00.000Z"),
      durationMinutes: 120,
      hourlyRateInternal: 250,
      billingStatus: "billed",
      status: "invoiced",
    });
    const period = await api("post", "/payroll-periods", A.finance.jwt).send({
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
    });
    const draft = await api("post", "/payroll-exports", A.finance.jwt).send({ payrollPeriodId: period.body.data.id });
    const added = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.finance.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(added.status).toBe(200);

    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.finance.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(finalized.body.data.status).toBe("finalized");
    expect(finalized.body.data.totalMinutes).toBe(120);

    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(stored.payrollStatus).toBe("exported");
    expect(stored.billingStatus).toBe("billed");
    expect(stored.approvalStatus).toBe("approved");

    const laterPeriod = await api("post", "/payroll-periods", A.finance.jwt).send({
      periodStart: "2026-09-01",
      periodEnd: "2026-09-30",
    });
    expect(laterPeriod.status).toBe(201);
    const laterDraft = await api("post", "/payroll-exports", A.finance.jwt).send({
      payrollPeriodId: laterPeriod.body.data.id,
    });
    const duplicate = await api("post", `/payroll-exports/${laterDraft.body.data.id}/lines`, A.finance.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(duplicate.status).toBe(409);

    const billedAfter = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Keep payroll exported after billing mark",
      status: "invoiced",
    });
    expect(billedAfter.status).toBe(200);
    expect(billedAfter.body.data.payrollStatus).toBe("exported");
    expect(billedAfter.body.data.billingStatus).toBe("billed");
  });

  test("a later rate change does not change the exported cost snapshot", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-10-06T08:00:00.000Z"),
      durationMinutes: 60,
      hourlyRateInternal: 245,
    });
    const period = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
    });
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: period.body.data.id });
    await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({ timeEntryIds: [entry.id] });
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(Number(finalized.body.data.lines[0].hourlyRate)).toBe(245);
    expect(Number(finalized.body.data.lines[0].lineAmount)).toBe(245);

    await prisma.timeEntry.update({
      where: { id: entry.id },
      data: { hourlyRateInternal: 399 },
    });

    const reloaded = await api("get", `/payroll-exports/${draft.body.data.id}`, A.finance.jwt);
    expect(reloaded.status).toBe(200);
    expect(Number(reloaded.body.data.lines[0].hourlyRate)).toBe(245);
    expect(Number(reloaded.body.data.totalAmount)).toBe(245);

    const csv = await api("get", `/payroll-exports/${draft.body.data.id}/csv`, A.finance.jwt);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("245");
    expect(csv.text).not.toContain("399");
    expect(csv.headers["x-payroll-csv-format"]).toBe("temporary");
  });

  test("a later employee rename does not change the finalized CSV or its checksum", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-05-08T08:00:00.000Z"),
      durationMinutes: 60,
      hourlyRateInternal: 245,
    });
    const worker = await prisma.user.findUnique({ where: { id: A.tech.id } });
    const originalName = worker.fullName;
    const period = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-05-01",
      periodEnd: "2026-05-31",
    });
    expect(period.status).toBe(201);
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: period.body.data.id });
    await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({ timeEntryIds: [entry.id] });
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    const checksum = finalized.body.data.fileChecksum;

    const first = await api("get", `/payroll-exports/${draft.body.data.id}/csv`, A.finance.jwt);
    expect(first.status).toBe(200);
    expect(first.headers["content-type"]).toMatch(/text\/csv/);
    expect(first.headers["x-payroll-csv-format"]).toBe("temporary");
    expect(first.text).toContain(originalName);
    expect(first.text).toContain("2026-05-08T08:00:00.000Z");
    expect(crypto.createHash("sha256").update(first.text, "utf8").digest("hex")).toBe(checksum);

    const renamed = await api("patch", `/users/${A.tech.id}`, A.admin.jwt).send({
      fullName: "Renamed Payroll Worker",
    });
    expect(renamed.status).toBe(200);

    const techPatch = await api("patch", `/time-entries/${entry.id}`, A.tech.jwt).send({
      startTime: "2026-05-08T09:30:00.000Z",
    });
    expect(techPatch.status).toBe(409);

    const adminOverride = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Attempt to change start time after approval",
      startTime: "2026-05-08T09:30:00.000Z",
    });
    expect([200, 409]).toContain(adminOverride.status);
    const afterOverride = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(afterOverride.startTime.toISOString()).toBe("2026-05-08T08:00:00.000Z");

    const beforeStartChange = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    await prisma.timeEntry.update({
      where: { id: entry.id },
      data: { startTime: new Date("2026-05-08T09:30:00.000Z") },
    });
    const afterStartChange = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(afterStartChange.startTime.toISOString()).toBe("2026-05-08T09:30:00.000Z");
    expect(beforeStartChange.startTime.toISOString()).toBe("2026-05-08T08:00:00.000Z");

    const second = await api("get", `/payroll-exports/${draft.body.data.id}/csv`, A.finance.jwt);
    expect(second.status).toBe(200);
    expect(second.text).toBe(first.text);
    expect(second.text).toContain(originalName);
    expect(second.text).toContain("2026-05-08T08:00:00.000Z");
    expect(second.text).not.toContain("Renamed Payroll Worker");
    expect(second.text).not.toContain("2026-05-08T09:30:00.000Z");
    expect(crypto.createHash("sha256").update(second.text, "utf8").digest("hex")).toBe(checksum);

    const reloaded = await api("get", `/payroll-exports/${draft.body.data.id}`, A.finance.jwt);
    expect(reloaded.body.data.fileChecksum).toBe(checksum);
    expect(reloaded.body.data.metadata).toBeUndefined();

    await prisma.user.update({
      where: { id: A.tech.id },
      data: { fullName: originalName },
    });
    await prisma.timeEntry.update({
      where: { id: entry.id },
      data: { startTime: new Date("2026-05-08T08:00:00.000Z") },
    });
  });

  test("technicians, leaders and another company cannot read payroll cost amounts", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-11-03T08:00:00.000Z"),
      durationMinutes: 30,
      hourlyRateInternal: 245,
    });
    const period = await api("post", "/payroll-periods", A.finance.jwt).send({
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
    });
    const draft = await api("post", "/payroll-exports", A.finance.jwt).send({ payrollPeriodId: period.body.data.id });
    await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.finance.jwt).send({ timeEntryIds: [entry.id] });

    expect((await api("get", "/payroll-periods", A.tech.jwt)).status).toBe(403);
    expect((await api("get", "/payroll-periods", A.leader.jwt)).status).toBe(403);
    expect((await api("get", `/payroll-exports/${draft.body.data.id}`, A.tech.jwt)).status).toBe(403);
    expect((await api("get", `/payroll-exports/${draft.body.data.id}/csv`, A.leader.jwt)).status).toBe(403);

    expect((await api("get", `/payroll-periods/${period.body.data.id}`, B.admin.jwt)).status).toBe(404);
    expect((await api("get", `/payroll-exports/${draft.body.data.id}`, B.finance.jwt)).status).toBe(404);
    const crossAdd = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, B.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(crossAdd.status).toBe(404);

    const financeView = await api("get", `/payroll-exports/${draft.body.data.id}`, A.finance.jwt);
    expect(financeView.status).toBe(200);
    expect(Number(financeView.body.data.totalAmount)).toBe(122.5);
  });

  test("payroll export does not mark an entry billed", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-12-02T08:00:00.000Z"),
      durationMinutes: 45,
      hourlyRateInternal: 240,
      billingStatus: "unbilled",
    });
    const period = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
    });
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: period.body.data.id });
    await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({ timeEntryIds: [entry.id] });
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(stored.payrollStatus).toBe("exported");
    expect(stored.billingStatus).toBe("unbilled");
  });
});
