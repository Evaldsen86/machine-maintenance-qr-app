const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Rates API (integration)", () => {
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
    const company = await prisma.company.create({ data: { name: `Rates ${label}`, slug: `rates-${crypto.randomUUID()}` } });
    companies.push(company.id);
    const leaderRole = await prisma.role.create({ data: { companyId: company.id, code: "leader", name: "leader" } });
    const financeRole = await prisma.role.create({ data: { companyId: company.id, code: "finance", name: "finance" } });
    const techRole = await prisma.role.create({ data: { companyId: company.id, code: "technician", name: "technician" } });
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const leader = await addUser(company.id, leaderRole, { fullName: `Leader ${label}` });
    const finance = await addUser(company.id, financeRole, { fullName: `Finance ${label}` });
    const tech = await addUser(company.id, techRole, { fullName: `Tech ${label}` });
    const otherTech = await addUser(company.id, techRole, { fullName: `Other Tech ${label}` });
    const machine = await prisma.machine.create({
      data: { companyId: company.id, name: `Machine ${label}`, model: "M", serialNumber: `SN-${crypto.randomUUID()}` },
    });
    const customer = await prisma.customer.create({ data: { companyId: company.id, name: `Fiktiv kunde ${label}` } });
    const workOrder = await prisma.workOrder.create({
      data: {
        companyId: company.id,
        number: `WO-${label}-${crypto.randomUUID().slice(0, 8)}`,
        title: `Fiktiv ordre ${label}`,
        customerId: customer.id,
        machineId: machine.id,
        responsibleUserId: leader.id,
        billingMode: "time_and_material",
      },
    });
    const task = await prisma.task.create({
      data: {
        companyId: company.id,
        machineId: machine.id,
        workOrderId: workOrder.id,
        title: `Fiktiv opgave ${label}`,
        status: "in_progress",
      },
    });
    return { company, admin, leader, finance, tech, otherTech, machine, customer, workOrder, task };
  };

  const submittedEntry = async (tenantRow, extra = {}) => {
    const start = extra.startTime || new Date("2026-06-15T08:00:00.000Z");
    const end = extra.endTime || new Date("2026-06-15T10:00:00.000Z");
    return prisma.timeEntry.create({
      data: {
        companyId: tenantRow.company.id,
        userId: extra.userId || tenantRow.tech.id,
        machineId: tenantRow.machine.id,
        taskId: extra.taskId === undefined ? tenantRow.task.id : extra.taskId,
        customerId: extra.customerId === undefined ? tenantRow.customer.id : extra.customerId,
        workOrderId: extra.workOrderId === undefined ? tenantRow.workOrder.id : extra.workOrderId,
        startTime: start,
        endTime: end,
        durationMinutes: 120,
        billableMinutes: extra.billableMinutes ?? 120,
        nonBillableMinutes: extra.billableMinutes === 0 ? 120 : 0,
        status: "submitted",
        approvalStatus: "submitted",
        submittedAt: new Date("2026-06-15T10:05:00.000Z"),
        description: extra.description || "Fiktiv tid",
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
      for (const model of [
        "auditLog",
        "authRefreshToken",
        "authSession",
        "timeEntry",
        "rateCard",
        "taskAssignee",
        "task",
        "workOrder",
        "project",
        "numberSequence",
        "customer",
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

  test("approval fails clearly when a required cost rate is missing and the entry stays submitted", async () => {
    const entry = await submittedEntry(A, { description: "Missing cost rate" });
    const approve = await api("post", `/time-entries/${entry.id}/approve`, A.leader.jwt).send({});
    expect(approve.status).toBe(409);
    expect(approve.body.message).toMatch(/cost rate is missing/i);

    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(stored.approvalStatus).toBe("submitted");
    expect(stored.approvedAt).toBeNull();
    expect(stored.hourlyRateInternal).toBeNull();
  });

  test("approval fails clearly when a required sales rate is missing", async () => {
    const cost = await api("post", "/rates", A.admin.jwt).send({
      kind: "cost",
      userId: A.tech.id,
      hourlyRate: 240,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(cost.status).toBe(201);

    const entry = await submittedEntry(A, { description: "Missing sales rate" });
    const approve = await api("post", `/time-entries/${entry.id}/approve`, A.leader.jwt).send({});
    expect(approve.status).toBe(409);
    expect(approve.body.message).toMatch(/sales rate is missing/i);

    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(stored.approvalStatus).toBe("submitted");
  });

  test("approval snapshots the rates that apply, and a later rate change does not alter the approved entry", async () => {
    const sale = await api("post", "/rates", A.finance.jwt).send({
      kind: "sale",
      customerId: A.customer.id,
      hourlyRate: 800,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(sale.status).toBe(201);

    const workOrderSale = await api("post", "/rates", A.finance.jwt).send({
      kind: "sale",
      workOrderId: A.workOrder.id,
      hourlyRate: 860,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(workOrderSale.status).toBe(201);

    const entry = await submittedEntry(A, { description: "Snapshot rates" });
    const approve = await api("post", `/time-entries/${entry.id}/approve`, A.leader.jwt).send({ leaderNotes: "OK" });
    expect(approve.status).toBe(200);
    expect(approve.body.data.approvalStatus).toBe("approved");
    expect(approve.body.data.hourlyRateInternal).toBeUndefined();
    expect(Number(approve.body.data.hourlyRateCustomer)).toBe(860);

    const financeApproved = await api("get", `/time-entries/${entry.id}`, A.finance.jwt);
    expect(financeApproved.status).toBe(200);
    expect(Number(financeApproved.body.data.hourlyRateInternal)).toBe(240);
    expect(Number(financeApproved.body.data.hourlyRateCustomer)).toBe(860);

    const laterCost = await api("post", "/rates", A.admin.jwt).send({
      kind: "cost",
      userId: A.tech.id,
      hourlyRate: 310,
      validFrom: "2026-06-01T00:00:00.000Z",
    });
    expect(laterCost.status).toBe(201);

    const laterSale = await api("post", "/rates", A.admin.jwt).send({
      kind: "sale",
      workOrderId: A.workOrder.id,
      hourlyRate: 990,
      validFrom: "2026-06-01T00:00:00.000Z",
    });
    expect(laterSale.status).toBe(201);

    const reloaded = await api("get", `/time-entries/${entry.id}`, A.admin.jwt);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.data.approvalStatus).toBe("approved");
    expect(Number(reloaded.body.data.hourlyRateInternal)).toBe(240);
    expect(Number(reloaded.body.data.hourlyRateCustomer)).toBe(860);

    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(Number(stored.hourlyRateInternal)).toBe(240);
    expect(Number(stored.hourlyRateCustomer)).toBe(860);
  });

  test("another company cannot read or write these rates", async () => {
    const own = await api("get", "/rates", A.admin.jwt);
    expect(own.status).toBe(200);
    expect(own.body.data.length).toBeGreaterThan(0);
    const rateId = own.body.data[0].id;

    const otherList = await api("get", "/rates", B.admin.jwt);
    expect(otherList.status).toBe(200);
    expect(otherList.body.data.map((row) => row.id)).not.toContain(rateId);

    expect((await api("get", `/rates/${rateId}`, B.admin.jwt)).status).toBe(404);
    expect((await api("delete", `/rates/${rateId}`, B.admin.jwt)).status).toBe(404);

    const crossWrite = await api("post", "/rates", B.admin.jwt).send({
      kind: "cost",
      userId: A.tech.id,
      hourlyRate: 1,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(crossWrite.status).toBe(404);

    const stillThere = await prisma.rateCard.findUnique({ where: { id: rateId } });
    expect(stillThere.deletedAt).toBeNull();
  });

  test("a technician cannot read cost rates or other employees' cost snapshots", async () => {
    const list = await api("get", "/rates", A.tech.jwt);
    expect(list.status).toBe(403);

    const costOnly = await api("get", "/rates?kind=cost", A.tech.jwt);
    expect(costOnly.status).toBe(403);

    const created = await api("post", "/rates", A.tech.jwt).send({
      kind: "cost",
      userId: A.otherTech.id,
      hourlyRate: 999,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(created.status).toBe(403);

    const otherCost = await api("post", "/rates", A.admin.jwt).send({
      kind: "cost",
      userId: A.otherTech.id,
      hourlyRate: 275,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(otherCost.status).toBe(201);

    const otherEntry = await submittedEntry(A, { userId: A.otherTech.id, description: "Other employee time" });
    const approved = await api("post", `/time-entries/${otherEntry.id}/approve`, A.leader.jwt).send({});
    expect(approved.status).toBe(200);

    const techView = await api("get", `/time-entries/${otherEntry.id}`, A.tech.jwt);
    expect(techView.status).toBe(403);

    const ownApproved = await prisma.timeEntry.findFirst({
      where: { companyId: A.company.id, userId: A.tech.id, approvalStatus: "approved" },
    });
    const ownView = await api("get", `/time-entries/${ownApproved.id}`, A.tech.jwt);
    expect(ownView.status).toBe(200);
    expect(ownView.body.data.hourlyRateInternal).toBeUndefined();

    const leaderView = await api("get", `/time-entries/${otherEntry.id}`, A.leader.jwt);
    expect(leaderView.status).toBe(200);
    expect(leaderView.body.data.hourlyRateInternal).toBeUndefined();

    const financeView = await api("get", `/time-entries/${otherEntry.id}`, A.finance.jwt);
    expect(financeView.status).toBe(200);
    expect(Number(financeView.body.data.hourlyRateInternal)).toBe(275);
  });

  test("changing a draft task refreshes billing links before approval snapshots the sales rate", async () => {
    const customerB = await prisma.customer.create({
      data: { companyId: A.company.id, name: "Fiktiv kunde B" },
    });
    const workOrderB = await prisma.workOrder.create({
      data: {
        companyId: A.company.id,
        number: `WO-B-${crypto.randomUUID().slice(0, 8)}`,
        title: "Fiktiv ordre B",
        customerId: customerB.id,
        machineId: A.machine.id,
        responsibleUserId: A.leader.id,
        billingMode: "time_and_material",
      },
    });
    const taskB = await prisma.task.create({
      data: {
        companyId: A.company.id,
        machineId: A.machine.id,
        workOrderId: workOrderB.id,
        title: "Fiktiv opgave B",
        status: "in_progress",
      },
    });

    const rateB = await api("post", "/rates", A.admin.jwt).send({
      kind: "sale",
      workOrderId: workOrderB.id,
      hourlyRate: 910,
      validFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(rateB.status).toBe(201);

    const draft = await prisma.timeEntry.create({
      data: {
        companyId: A.company.id,
        userId: A.tech.id,
        machineId: A.machine.id,
        taskId: A.task.id,
        customerId: A.customer.id,
        workOrderId: A.workOrder.id,
        startTime: new Date("2026-06-17T08:00:00.000Z"),
        endTime: new Date("2026-06-17T09:00:00.000Z"),
        durationMinutes: 60,
        billableMinutes: 60,
        status: "active",
        approvalStatus: "draft",
        description: "Skift opgave",
      },
    });

    const patched = await api("patch", `/time-entries/${draft.id}`, A.tech.jwt).send({ taskId: taskB.id });
    expect(patched.status).toBe(200);
    expect(patched.body.data.taskId).toBe(taskB.id);
    expect(patched.body.data.workOrderId).toBe(workOrderB.id);
    expect(patched.body.data.customerId).toBe(customerB.id);

    const submitted = await api("post", `/time-entries/${draft.id}/submit`, A.tech.jwt).send({});
    expect(submitted.status).toBe(200);

    const approve = await api("post", `/time-entries/${draft.id}/approve`, A.leader.jwt).send({});
    expect(approve.status).toBe(200);
    expect(Number(approve.body.data.hourlyRateCustomer)).toBe(910);

    const stored = await prisma.timeEntry.findUnique({ where: { id: draft.id } });
    expect(stored.workOrderId).toBe(workOrderB.id);
    expect(stored.customerId).toBe(customerB.id);
    expect(Number(stored.hourlyRateCustomer)).toBe(910);
  });

  test("concurrent rate creates for the same subject cannot both commit", async () => {
    const payload = {
      kind: "cost",
      userId: A.otherTech.id,
      hourlyRate: 255,
      validFrom: "2026-03-01T00:00:00.000Z",
    };
    const [first, second] = await Promise.all([
      api("post", "/rates", A.admin.jwt).send(payload),
      api("post", "/rates", A.finance.jwt).send({ ...payload, hourlyRate: 265 }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const stored = await prisma.rateCard.findMany({
      where: {
        companyId: A.company.id,
        userId: A.otherTech.id,
        deletedAt: null,
        validFrom: new Date("2026-03-01T00:00:00.000Z"),
      },
    });
    expect(stored).toHaveLength(1);
  });

  test("draft entries cannot be approved even when rates exist", async () => {
    const draft = await prisma.timeEntry.create({
      data: {
        companyId: A.company.id,
        userId: A.tech.id,
        machineId: A.machine.id,
        startTime: new Date("2026-06-16T08:00:00.000Z"),
        endTime: new Date("2026-06-16T09:00:00.000Z"),
        durationMinutes: 60,
        billableMinutes: 60,
        status: "active",
        approvalStatus: "draft",
      },
    });
    const approve = await api("post", `/time-entries/${draft.id}/approve`, A.leader.jwt).send({});
    expect(approve.status).toBe(409);
    expect(approve.body.message).toMatch(/submitted/i);
    const stored = await prisma.timeEntry.findUnique({ where: { id: draft.id } });
    expect(stored.approvalStatus).toBe("draft");
  });
});
