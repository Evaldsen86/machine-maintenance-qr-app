const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL) &&
  Boolean(process.env.JWT_SECRET);

const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Tenant isolation API (integration)", () => {
  let app;
  let prisma;
  let jwt;
  let A;
  let B;
  const createdCompanyIds = [];

  const api = (method, path, token) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const createTenant = async (label) => {
    const { issueTestAccessToken } = require("./support/issueToken");
    const suffix = crypto.randomBytes(6).toString("hex");
    const company = await prisma.company.create({
      data: { name: `Isolation ${label} ${suffix}`, slug: `iso-${label}-${suffix}` },
    });
    createdCompanyIds.push(company.id);
    const companyId = company.id;
    const user = await prisma.user.create({
      data: {
        companyId,
        email: `admin-${label}-${suffix}@example.test`,
        fullName: `Admin ${label}`,
        passwordHash: "not-a-login-hash",
        isCompanyAdmin: true,
      },
    });
    const role = await prisma.role.create({ data: { companyId, code: "iso_role", name: "Iso" } });
    const machine = await prisma.machine.create({
      data: { companyId, name: `Machine ${label}`, model: "M", serialNumber: `SN-${suffix}` },
    });
    const task = await prisma.task.create({ data: { companyId, machineId: machine.id, title: `Task ${label}` } });
    const customer = await prisma.customer.create({ data: { companyId, name: `Customer ${label}` } });
    const offer = await prisma.offer.create({
      data: { companyId, offerNumber: `T-${suffix}`, customerName: `Customer ${label}` },
    });
    const qr = await prisma.qRCode.create({
      data: { companyId, machineId: machine.id, qrToken: `qr-${label}-${suffix}` },
    });
    const start = new Date(Date.now() - 2 * 3600 * 1000);
    const entry = await prisma.timeEntry.create({
      data: {
        companyId,
        userId: user.id,
        machineId: machine.id,
        taskId: task.id,
        startTime: start,
        endTime: new Date(start.getTime() + 3600 * 1000),
        durationMinutes: 60,
        billableMinutes: 60,
        status: "submitted",
        approvalStatus: "submitted",
        submittedAt: new Date(),
      },
    });
    const outbox = await prisma.emailOutbox.create({
      data: {
        companyId,
        notificationType: "time_entry_submitted",
        entityType: "time_entry",
        recipientEmail: user.email,
        subject: "Isolation",
        bodyText: "Isolation",
        status: "cancelled",
        idempotencyKey: `iso-${suffix}`,
      },
    });
    return { company, user, role, machine, task, customer, offer, qr, entry, outbox, token: await issueTestAccessToken(user) };
  };

  const clearActive = () =>
    prisma.timeEntry.deleteMany({
      where: { companyId: A.company.id, OR: [{ status: "active" }, { approvalStatus: "running" }] },
    });

  beforeAll(async () => {
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    jwt = require("jsonwebtoken");
    A = await createTenant("a");
    B = await createTenant("b");
  }, 30000);

  afterEach(async () => {
    if (A) await clearActive();
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { companyId: { in: createdCompanyIds } };
    for (const model of ["auditLog", "authRefreshToken", "authSession", "emailOutbox", "timeEntry", "rateCard", "qRCode", "taskAssignee", "task", "workOrder", "project", "numberSequence", "offer", "customer", "machine", "userRole", "role", "user"]) {
      await prisma[model].deleteMany({ where });
    }
    await prisma.company.deleteMany({ where: { id: { in: createdCompanyIds } } });
    await prisma.$disconnect();
  }, 30000);

  test("company endpoint returns only the caller's company", async () => {
    const res = await api("get", "/companies/me", A.token);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(A.company.id);
  });

  test.each([
    ["/users", "user"],
    ["/roles", "role"],
    ["/machines", "machine"],
    ["/qr-codes", "qr"],
    ["/time-entries/queue", "entry"],
    ["/email-outbox", "outbox"],
  ])("list %s excludes other companies", async (path, key) => {
    const res = await api("get", path, A.token);
    expect(res.status).toBe(200);
    const ids = res.body.data.map((row) => row.id);
    expect(ids).toContain(A[key].id);
    expect(ids).not.toContain(B[key].id);
  });

  test("reading another company's records returns 404", async () => {
    for (const path of [
      `/machines/${B.machine.id}`,
      `/machines/${B.machine.id}/time-entries`,
      `/tasks/${B.task.id}`,
      `/tasks/${B.task.id}/time-entries`,
      `/customers/${B.customer.id}`,
      `/qr-codes/${B.qr.id}`,
      `/time-entries/${B.entry.id}`,
    ]) {
      expect((await api("get", path, A.token)).status).toBe(404);
    }
    expect((await api("post", "/qr-codes/validate", A.token).send({ qrToken: B.qr.qrToken })).status).toBe(404);
  });

  test("modifying another company's records returns 404 and changes nothing", async () => {
    const calls = [
      ["patch", `/machines/${B.machine.id}`, { name: "Hacked" }],
      ["delete", `/machines/${B.machine.id}`, {}],
      ["patch", `/users/${B.user.id}`, { status: "disabled" }],
      ["post", "/qr-codes", { machineId: B.machine.id }],
      ["post", `/time-entries/${B.entry.id}/approve`, {}],
      ["post", `/time-entries/${B.entry.id}/reject`, { leaderNotes: "x" }],
      ["post", `/time-entries/${B.entry.id}/request-correction`, { leaderNotes: "x" }],
      ["post", `/time-entries/${B.entry.id}/submit`, {}],
      ["post", `/time-entries/${B.entry.id}/stop`, {}],
      ["patch", `/time-entries/${B.entry.id}`, { description: "x" }],
      ["patch", `/time-entries/${B.entry.id}/admin`, { reason: "x", status: "approved" }],
    ];
    for (const [method, path, body] of calls) {
      expect([path, (await api(method, path, A.token).send(body)).status]).toEqual([path, 404]);
    }
    expect((await prisma.timeEntry.findUnique({ where: { id: B.entry.id } })).status).toBe("submitted");
    const machine = await prisma.machine.findUnique({ where: { id: B.machine.id } });
    expect(machine.name).toBe(B.machine.name);
    expect(machine.deletedAt).toBeNull();
  });

  test.each([
    ["machineId", "machine"],
    ["taskId", "task"],
    ["customerId", "customer"],
    ["offerId", "offer"],
  ])("starting a timer with another company's %s is rejected", async (field, key) => {
    const res = await api("post", "/time-entries/start", A.token).send({ [field]: B[key].id });
    expect(res.status).toBe(404);
  });

  test.each([
    ["machineId", "machine"],
    ["taskId", "task"],
  ])("patching a time entry with another company's %s is rejected", async (field, key) => {
    // Submitted entries are locked (P1-6), so this isolation check uses a running timer.
    const started = await api("post", "/time-entries/start", A.token).send({
      machineId: A.machine.id,
      taskId: A.task.id,
    });
    expect(started.status).toBe(201);
    const res = await api("patch", `/time-entries/${started.body.data.id}`, A.token).send({ [field]: B[key].id });
    expect(res.status).toBe(404);
    expect((await prisma.timeEntry.findUnique({ where: { id: started.body.data.id } }))[field]).toBe(A[key].id);
  });

  test("same-company references are still accepted", async () => {
    const started = await api("post", "/time-entries/start", A.token).send({
      taskId: A.task.id,
      customerId: A.customer.id,
      offerId: A.offer.id,
    });
    expect(started.status).toBe(201);
    const patched = await api("patch", `/time-entries/${started.body.data.id}`, A.token).send({
      machineId: A.machine.id,
      taskId: A.task.id,
    });
    expect(patched.status).toBe(200);
  });

  test("a companyId in the body cannot move a record to another company", async () => {
    const res = await api("post", "/machines", A.token).send({
      name: "Spoof",
      model: "M",
      serialNumber: `SPOOF-${Date.now()}`,
      companyId: B.company.id,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.companyId).toBe(A.company.id);
  });

  test("a token pairing user A with company B is rejected", async () => {
    const token = jwt.sign({ sub: A.user.id, companyId: B.company.id }, process.env.JWT_SECRET, { expiresIn: "5m" });
    expect((await api("get", "/machines", token)).status).toBe(401);
  });

  test("expired and tampered tokens are rejected with 401", async () => {
    const expired = jwt.sign({ sub: A.user.id, companyId: A.company.id }, process.env.JWT_SECRET, { expiresIn: -10 });
    expect((await api("get", "/machines", expired)).status).toBe(401);
    expect((await api("get", "/machines", "not.a.token")).status).toBe(401);
  });

  test("a disabled user's existing token stops working", async () => {
    const { issueTestAccessToken } = require("./support/issueToken");
    const user = await prisma.user.create({
      data: {
        companyId: A.company.id,
        email: `disabled-${Date.now()}@example.test`,
        fullName: "Disabled",
        passwordHash: "not-a-login-hash",
        isCompanyAdmin: true,
      },
    });
    const token = await issueTestAccessToken(user);
    expect((await api("get", "/machines", token)).status).toBe(200);
    await prisma.user.update({ where: { id: user.id }, data: { status: "disabled" } });
    expect((await api("get", "/machines", token)).status).toBe(401);
  });
});
