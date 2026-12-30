const request = require("supertest");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL) &&
  Boolean(process.env.JWT_SECRET);

describe("Time entries API (integration)", () => {
  if (!RUN_DB_TESTS) {
    test.skip("skipped (set RUN_PHASE6A_DB_TESTS=true and configure DATABASE_URL/JWT_SECRET)", () => {
    });
    return;
  }

  const { app } = require("../src/app");
  const { prisma } = require("../src/lib/prisma");

  const leaderEmail = (process.env.SEED_LEADER_EMAIL || "leader@maskiina.local").toLowerCase();
  const techEmail = (process.env.SEED_TECH_EMAIL || "tech@maskiina.local").toLowerCase();
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@maskiina.local").toLowerCase();
  const password = require("./support/seedCredentials").password;

  let leaderToken;
  let techToken;
  let adminToken;
  let machineId;
  let taskId;
  let entryId;
  let companyId;

  const futureEndTime = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  const login = async (email) => {
    const res = await request(app).post("/api/v1/auth/login").send({
      companySlug: process.env.SEED_COMPANY_SLUG || "default-company",
      email,
      password,
    });
    expect(res.status).toBe(200);
    return res.body.token;
  };

  beforeAll(async () => {
    await prisma.$connect();
    require("./support/seedCredentials").runSeed();

    leaderToken = await login(leaderEmail);
    techToken = await login(techEmail);
    adminToken = await login(adminEmail);

    const techUser = await prisma.user.findFirst({ where: { email: techEmail } });
    companyId = techUser.companyId;
    await prisma.rateCard.deleteMany({ where: { companyId } });

    const costRate = await request(app)
      .post("/api/v1/rates")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        kind: "cost",
        userId: techUser.id,
        hourlyRate: 210,
        validFrom: "2020-01-01T00:00:00.000Z",
      });
    expect(costRate.status).toBe(201);

    const machineRes = await request(app)
      .post("/api/v1/machines")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Time Test Machine",
        model: "TT-1",
        serialNumber: "TIME-TEST-" + Date.now(),
        specifications: {},
        status: "active",
      });
    expect(machineRes.status).toBe(201);
    machineId = machineRes.body.data.id;

    const task = await prisma.task.create({
      data: {
        companyId,
        machineId,
        title: "Time test task",
        status: "in_progress",
      },
    });
    taskId = task.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test("Technician can start, stop, and submit time entry", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, taskId, description: "Repair work" });
    expect(startRes.status).toBe(201);
    entryId = startRes.body.data.id;
    expect(startRes.body.data.status).toBe("active");

    const activeRes = await request(app)
      .get("/api/v1/time-entries/active")
      .set("Authorization", `Bearer ${techToken}`);
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.data.id).toBe(entryId);

    const startTime = startRes.body.data.startTime;
    const endTime = new Date(new Date(startTime).getTime() + 60 * 60 * 1000).toISOString();

    const stopRes = await request(app)
      .post(`/api/v1/time-entries/${entryId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime, breakMinutes: 0, description: "Repair work done" });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.durationMinutes).toBeGreaterThan(0);

    const submitRes = await request(app)
      .post(`/api/v1/time-entries/${entryId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe("submitted");
  });

  test("Leader can view queue and approve time entry", async () => {
    const queueRes = await request(app)
      .get("/api/v1/time-entries/queue")
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.data.some((e) => e.id === entryId)).toBe(true);

    const approveRes = await request(app)
      .post(`/api/v1/time-entries/${entryId}/approve`)
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({ leaderNotes: "Looks good" });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe("approved");
  });

  test("Audit log records status changes", async () => {
    const logs = await prisma.auditLog.findMany({
      where: { companyId, entityType: "time_entry", entityId: entryId },
      orderBy: { createdAt: "asc" },
    });
    const actions = logs.map((l) => l.action);
    expect(actions).toContain("create");
    expect(actions).toContain("submit");
    expect(actions).toContain("approve");
  });

  test("Machine and task history endpoints return entries", async () => {
    const machineHistory = await request(app)
      .get(`/api/v1/machines/${machineId}/time-entries`)
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(machineHistory.status).toBe(200);
    expect(machineHistory.body.data.some((e) => e.id === entryId)).toBe(true);

    const taskHistory = await request(app)
      .get(`/api/v1/tasks/${taskId}/time-entries`)
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(taskHistory.status).toBe(200);
    expect(taskHistory.body.data.some((e) => e.id === entryId)).toBe(true);
  });

  test("Leader can reject and request correction on submitted entries", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Second entry" });
    const id = startRes.body.data.id;

    await request(app)
      .post(`/api/v1/time-entries/${id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({
        endTime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });

    await request(app)
      .post(`/api/v1/time-entries/${id}/submit`)
      .set("Authorization", `Bearer ${techToken}`);

    const rejectRes = await request(app)
      .post(`/api/v1/time-entries/${id}/reject`)
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({ leaderNotes: "Wrong machine" });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data.status).toBe("rejected");

    const start2 = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId });
    const id2 = start2.body.data.id;
    await request(app).post(`/api/v1/time-entries/${id2}/stop`).set("Authorization", `Bearer ${techToken}`).send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${id2}/submit`).set("Authorization", `Bearer ${techToken}`);

    const correctionRes = await request(app)
      .post(`/api/v1/time-entries/${id2}/request-correction`)
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({ leaderNotes: "Please add parts" });
    expect(correctionRes.status).toBe(200);
    expect(correctionRes.body.data.status).toBe("correction_requested");
  });

  test("Admin can override entry with audit reason", async () => {
    const overrideRes = await request(app)
      .patch(`/api/v1/time-entries/${entryId}/admin`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Correcting billable minutes", billableMinutes: 30 });
    expect(overrideRes.status).toBe(200);

    const audit = await prisma.auditLog.findFirst({
      where: {
        companyId,
        entityType: "time_entry",
        entityId: entryId,
        action: "update",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.details?.override).toBe(true);
    expect(audit?.details?.reason).toBe("Correcting billable minutes");
  });

  test("Technician cannot approve own entry", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId });
    const id = startRes.body.data.id;
    await request(app).post(`/api/v1/time-entries/${id}/stop`).set("Authorization", `Bearer ${techToken}`).send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${id}/submit`).set("Authorization", `Bearer ${techToken}`);

    const res = await request(app)
      .post(`/api/v1/time-entries/${id}/approve`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(res.status).toBe(403);
  });

  test("Concurrent starts create only one running timer", async () => {
    const payload = { machineId, description: "Concurrent start" };
    const [first, second] = await Promise.all([
      request(app).post("/api/v1/time-entries/start").set("Authorization", `Bearer ${techToken}`).send(payload),
      request(app).post("/api/v1/time-entries/start").set("Authorization", `Bearer ${techToken}`).send(payload),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    const winner = first.status === 201 ? first : second;
    const running = await prisma.timeEntry.count({
      where: { companyId, userId: (await prisma.user.findFirst({ where: { email: techEmail } })).id, approvalStatus: "running", deletedAt: null },
    });
    expect(running).toBe(1);
    await request(app)
      .post(`/api/v1/time-entries/${winner.body.data.id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${winner.body.data.id}/submit`).set("Authorization", `Bearer ${techToken}`);
  });

  test("Technician gets 409 when changing a submitted or approved entry", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Lock test" });
    const id = startRes.body.data.id;
    await request(app).post(`/api/v1/time-entries/${id}/stop`).set("Authorization", `Bearer ${techToken}`).send({ endTime: futureEndTime() });
    const submitted = await request(app).post(`/api/v1/time-entries/${id}/submit`).set("Authorization", `Bearer ${techToken}`);
    expect(submitted.status).toBe(200);

    const patchSubmitted = await request(app)
      .patch(`/api/v1/time-entries/${id}`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ description: "Should be locked" });
    expect(patchSubmitted.status).toBe(409);

    const approved = await request(app)
      .post(`/api/v1/time-entries/${id}/approve`)
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({ leaderNotes: "Locked after approval" });
    expect(approved.status).toBe(200);
    expect(approved.body.data.payrollStatus).toBe("eligible");

    const patchApproved = await request(app)
      .patch(`/api/v1/time-entries/${id}`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ description: "Still locked" });
    expect(patchApproved.status).toBe(409);
  });

  test("An invoiced entry can still be payable", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Invoice independence" });
    const id = startRes.body.data.id;
    await request(app).post(`/api/v1/time-entries/${id}/stop`).set("Authorization", `Bearer ${techToken}`).send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${id}/submit`).set("Authorization", `Bearer ${techToken}`);
    const approved = await request(app)
      .post(`/api/v1/time-entries/${id}/approve`)
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({});
    expect(approved.status).toBe(200);
    expect(approved.body.data.payrollStatus).toBe("eligible");

    const invoiced = await request(app)
      .patch(`/api/v1/time-entries/${id}/admin`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "Mark billed without touching payroll", status: "invoiced" });
    expect(invoiced.status).toBe(200);
    expect(invoiced.body.data.billingStatus).toBe("billed");
    expect(invoiced.body.data.payrollStatus).toBe("eligible");
    expect(invoiced.body.data.approvalStatus).toBe("approved");
    expect(invoiced.body.data.status).toBe("invoiced");
  });

  test("PATCH end time on a running timer moves it to draft and frees the slot", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Patch end time" });
    expect(startRes.status).toBe(201);
    const id = startRes.body.data.id;
    const startTime = startRes.body.data.startTime;
    const endTime = new Date(new Date(startTime).getTime() + 60 * 60 * 1000).toISOString();

    const patchRes = await request(app)
      .patch(`/api/v1/time-entries/${id}`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ startTime, endTime, description: "Ended by edit" });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.approvalStatus).toBe("draft");
    expect(patchRes.body.data.status).toBe("active");
    expect(patchRes.body.data.endTime).toBeTruthy();
    expect(patchRes.body.data.durationMinutes).toBeGreaterThan(0);

    const next = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId });
    expect(next.status).toBe(201);

    const submitRes = await request(app)
      .post(`/api/v1/time-entries/${id}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.approvalStatus).toBe("submitted");

    await request(app)
      .post(`/api/v1/time-entries/${next.body.data.id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${next.body.data.id}/submit`).set("Authorization", `Bearer ${techToken}`);
  });

  test("A description-only PATCH leaves a running timer running", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Still running" });
    expect(startRes.status).toBe(201);
    const id = startRes.body.data.id;

    const patchRes = await request(app)
      .patch(`/api/v1/time-entries/${id}`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ description: "Still running, notes only" });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.approvalStatus).toBe("running");
    expect(patchRes.body.data.endTime).toBeFalsy();

    const activeRes = await request(app)
      .get("/api/v1/time-entries/active")
      .set("Authorization", `Bearer ${techToken}`);
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.data.id).toBe(id);
    expect(activeRes.body.data.approvalStatus).toBe("running");

    await request(app)
      .post(`/api/v1/time-entries/${id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${id}/submit`).set("Authorization", `Bearer ${techToken}`);
  });

  test("manual entry preserves explicit billableMinutes including partial and zero", async () => {
    const start = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const end = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const partial = await request(app)
      .post("/api/v1/time-entries")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, startTime: start, endTime: end, billableMinutes: 30 });
    expect(partial.status).toBe(201);
    expect(partial.body.data.durationMinutes).toBe(60);
    expect(partial.body.data.billableMinutes).toBe(30);

    const zeroBillable = await request(app)
      .post("/api/v1/time-entries")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, startTime: start, endTime: end, billableMinutes: 0 });
    expect(zeroBillable.status).toBe(201);
    expect(zeroBillable.body.data.billableMinutes).toBe(0);
  });

  test("manual entry rejects cross-tenant customerId and offerId", async () => {
    const otherCompany = await prisma.company.create({
      data: { name: "Other Co", slug: `other-co-${Date.now()}` },
    });
    const otherCustomer = await prisma.customer.create({
      data: { companyId: otherCompany.id, name: "Other customer" },
    });
    const otherOffer = await prisma.offer.create({
      data: {
        companyId: otherCompany.id,
        offerNumber: `OO-${Date.now()}`,
        customerName: "Other customer",
      },
    });
    const start = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const end = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const badCustomer = await request(app)
      .post("/api/v1/time-entries")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, startTime: start, endTime: end, customerId: otherCustomer.id });
    expect(badCustomer.status).toBe(404);

    const badOffer = await request(app)
      .post("/api/v1/time-entries")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, startTime: start, endTime: end, offerId: otherOffer.id });
    expect(badOffer.status).toBe(404);
  });

  test("Technician can create manual entry, list, submit, batch approve, archive, and delete draft", async () => {
    const startTime = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const endTime = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    const manualRes = await request(app)
      .post("/api/v1/time-entries")
      .set("Authorization", `Bearer ${techToken}`)
      .send({
        machineId,
        taskId,
        description: "Manual workshop time",
        startTime,
        endTime,
        billableMinutes: 60,
        submit: true,
      });
    expect(manualRes.status).toBe(201);
    expect(manualRes.body.data.source).toBe("manual");
    expect(manualRes.body.data.status).toBe("submitted");
    const manualId = manualRes.body.data.id;

    const listRes = await request(app)
      .get("/api/v1/time-entries?status=completed")
      .set("Authorization", `Bearer ${techToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((e) => e.id === manualId)).toBe(true);

    const listStart = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Batch approve target" });
    const batchId = listStart.body.data.id;
    await request(app)
      .post(`/api/v1/time-entries/${batchId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
    await request(app)
      .post(`/api/v1/time-entries/${batchId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);

    const batchRes = await request(app)
      .post("/api/v1/time-entries/batch-approve")
      .set("Authorization", `Bearer ${leaderToken}`)
      .send({ ids: [manualId, batchId] });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.data.approved.length).toBeGreaterThanOrEqual(2);

    const archiveRes = await request(app)
      .post(`/api/v1/time-entries/${manualId}/archive`)
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.data.archivedAt).toBeTruthy();

    const archivedList = await request(app)
      .get("/api/v1/time-entries?archivedOnly=true")
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(archivedList.body.data.some((e) => e.id === manualId)).toBe(true);

    const unarchiveRes = await request(app)
      .post(`/api/v1/time-entries/${manualId}/unarchive`)
      .set("Authorization", `Bearer ${leaderToken}`);
    expect(unarchiveRes.status).toBe(200);
    expect(unarchiveRes.body.data.archivedAt).toBeFalsy();

    const draftStart = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Delete me" });
    const draftId = draftStart.body.data.id;
  await request(app)
      .post(`/api/v1/time-entries/${draftId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
  const delRes = await request(app)
      .delete(`/api/v1/time-entries/${draftId}`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.deleted).toBe(true);
  });

  test("A stop that rounds to 0 minutes cannot be submitted", async () => {
    const startRes = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Zero minutes" });
    const id = startRes.body.data.id;
    const startTime = startRes.body.data.startTime;
    const stopRes = await request(app)
      .post(`/api/v1/time-entries/${id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: startTime });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.durationMinutes).toBe(0);

    const submitRes = await request(app)
      .post(`/api/v1/time-entries/${id}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submitRes.status).toBe(400);

    const next = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId });
    expect(next.status).toBe(201);
    await request(app)
      .post(`/api/v1/time-entries/${next.body.data.id}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });
    await request(app).post(`/api/v1/time-entries/${next.body.data.id}/submit`).set("Authorization", `Bearer ${techToken}`);
  });
});
