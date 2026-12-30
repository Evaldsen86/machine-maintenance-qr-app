const request = require("supertest");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL) &&
  Boolean(process.env.JWT_SECRET);

describe("Email notifications API (integration)", () => {
  if (!RUN_DB_TESTS) {
    test("skipped (set RUN_PHASE6A_DB_TESTS=true and configure DATABASE_URL/JWT_SECRET)", () => {
      expect(true).toBe(true);
    });
    return;
  }

  // Force console provider for tests (no real SMTP)
  process.env.EMAIL_ENABLED = "true";
  process.env.EMAIL_PROVIDER = "console";
  process.env.EMAIL_PROCESS_ON_ENQUEUE = "false";

  const { app } = require("../src/app");
  const { prisma } = require("../src/lib/prisma");
  const { setEmailProviderForTests, processEmailOutbox } = require("../src/email/emailDispatcher");
  const { claimDueEmails } = require("../src/email/emailOutboxService");
  const { resolveRecipients } = require("../src/email/recipientResolver");
  const { NOTIFICATION_TYPES } = require("../src/email/notificationTypes");

  const leaderEmail = (process.env.SEED_LEADER_EMAIL || "leader@maskiina.local").toLowerCase();
  const techEmail = (process.env.SEED_TECH_EMAIL || "tech@maskiina.local").toLowerCase();
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@maskiina.local").toLowerCase();
  const password = process.env.SEED_TECH_PASSWORD || "ChangeMe123!";

  let adminToken;
  let leaderToken;
  let techToken;
  let companyId;
  let otherCompanyId;
  let machineId;
  let leaderUserId;
  let adminUserId;
  let techUserId;

  const login = async (email) => {
    const res = await request(app).post("/api/v1/auth/login").send({ email, password });
    expect(res.status).toBe(200);
    return res.body.token;
  };

  const futureEndTime = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  beforeAll(async () => {
    await prisma.$connect();
    const { execSync } = require("child_process");
    execSync("node src/scripts/seed.js", { cwd: __dirname + "/.." });

    adminToken = await login(adminEmail);
    leaderToken = await login(leaderEmail);
    techToken = await login(techEmail);

    const adminUser = await prisma.user.findFirst({ where: { email: adminEmail } });
    const leaderUser = await prisma.user.findFirst({ where: { email: leaderEmail } });
    const techUser = await prisma.user.findFirst({ where: { email: techEmail } });
    companyId = adminUser.companyId;
    adminUserId = adminUser.id;
    leaderUserId = leaderUser.id;
    techUserId = techUser.id;

    const other = await prisma.company.create({
      data: {
        name: "Other Co Email Test",
        slug: "other-email-" + Date.now(),
        status: "active",
      },
    });
    otherCompanyId = other.id;
    await prisma.user.create({
      data: {
        companyId: otherCompanyId,
        email: "outsider-" + Date.now() + "@other.local",
        fullName: "Outsider",
        passwordHash: adminUser.passwordHash,
        status: "active",
        isCompanyAdmin: true,
      },
    });

    const machineRes = await request(app)
      .post("/api/v1/machines")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Email Test Machine",
        model: "ET-1",
        serialNumber: "EMAIL-TEST-" + Date.now(),
        specifications: {},
        status: "active",
      });
    expect(machineRes.status).toBe(201);
    machineId = machineRes.body.data.id;
  });

  afterAll(async () => {
    await prisma.emailOutbox.deleteMany({ where: { companyId } });
    await prisma.companyNotificationSetting.deleteMany({ where: { companyId } });
    if (otherCompanyId) {
      await prisma.user.deleteMany({ where: { companyId: otherCompanyId } });
      await prisma.company.delete({ where: { id: otherCompanyId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.emailOutbox.deleteMany({ where: { companyId } });
    setEmailProviderForTests(null);
  });

  test("unauthorized user cannot modify notification settings", async () => {
    const res = await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${techToken}`)
      .send({
        enabled: true,
        recipientConfig: { userIds: [], roleCodes: ["leader"], externalEmails: [] },
      });
    expect(res.status).toBe(403);
  });

  test("admin can configure selected user, role, and external recipients", async () => {
    const res = await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        enabled: true,
        recipientConfig: {
          userIds: [leaderUserId],
          roleCodes: ["admin"],
          externalEmails: ["finance@example.com"],
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.data.enabled).toBe(true);
    expect(res.body.data.recipientConfig.userIds).toContain(leaderUserId);
    expect(res.body.data.recipientConfig.roleCodes).toContain("admin");
    expect(res.body.data.recipientConfig.externalEmails).toContain("finance@example.com");
  });

  test("rejects recipient user from another company", async () => {
    const outsider = await prisma.user.findFirst({ where: { companyId: otherCompanyId } });
    const res = await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        enabled: true,
        recipientConfig: {
          userIds: [outsider.id],
          roleCodes: [],
          externalEmails: [],
        },
      });
    expect(res.status).toBe(400);
  });

  test("resolveRecipients: user, role, external + cross-tenant isolation", async () => {
    const recipients = await resolveRecipients(companyId, {
      userIds: [leaderUserId],
      roleCodes: ["admin"],
      externalEmails: ["external@example.com"],
    });
    const emails = recipients.map((r) => r.email);
    expect(emails).toContain(leaderEmail);
    expect(emails).toContain(adminEmail);
    expect(emails).toContain("external@example.com");
    expect(emails.every((e) => !e.includes("@other.local"))).toBe(true);

    const otherRecipients = await resolveRecipients(otherCompanyId, {
      userIds: [leaderUserId],
      roleCodes: ["leader"],
      externalEmails: [],
    });
    expect(otherRecipients.find((r) => r.email === leaderEmail)).toBeUndefined();
  });

  test("email disabled: submit succeeds without outbox rows", async () => {
    await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        enabled: false,
        recipientConfig: {
          userIds: [],
          roleCodes: ["leader"],
          externalEmails: [],
        },
      });

    const start = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Disabled email test" });
    expect(start.status).toBe(201);
    const entryId = start.body.data.id;

    await request(app)
      .post(`/api/v1/time-entries/${entryId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });

    const submit = await request(app)
      .post(`/api/v1/time-entries/${entryId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe("submitted");

    const outbox = await prisma.emailOutbox.findMany({
      where: { companyId, entityId: entryId },
    });
    expect(outbox.length).toBe(0);
  });

  test("console provider successful delivery + duplicate prevention", async () => {
    await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        enabled: true,
        recipientConfig: {
          userIds: [leaderUserId],
          roleCodes: [],
          externalEmails: ["billing@example.com"],
        },
      });

    const start = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Email delivery test" });
    const entryId = start.body.data.id;

    await request(app)
      .post(`/api/v1/time-entries/${entryId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });

    const submit = await request(app)
      .post(`/api/v1/time-entries/${entryId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submit.status).toBe(200);

    let outbox = await prisma.emailOutbox.findMany({
      where: { companyId, entityId: entryId, notificationType: NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED },
    });
    expect(outbox.length).toBe(2);

    const result = await processEmailOutbox(20);
    expect(result.sent).toBeGreaterThanOrEqual(2);

    outbox = await prisma.emailOutbox.findMany({ where: { companyId, entityId: entryId } });
    expect(outbox.every((r) => r.status === "sent")).toBe(true);

    // Re-submit same entry (already submitted) — still 200-ish conflict or ok; ensure no extra mails for same key
    const countBefore = await prisma.emailOutbox.count({ where: { companyId, entityId: entryId } });
    await request(app)
      .post(`/api/v1/time-entries/${entryId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    const countAfter = await prisma.emailOutbox.count({ where: { companyId, entityId: entryId } });
    expect(countAfter).toBe(countBefore);
  });

  test("failed delivery records error and retries; submit still succeeds", async () => {
    let calls = 0;
    setEmailProviderForTests({
      name: "failing",
      async send() {
        calls += 1;
        throw new Error("SMTP down");
      },
    });

    await request(app)
      .put("/api/v1/notification-settings/time_entry_submitted")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        enabled: true,
        recipientConfig: {
          userIds: [],
          roleCodes: [],
          externalEmails: ["retry@example.com"],
        },
      });

    const start = await request(app)
      .post("/api/v1/time-entries/start")
      .set("Authorization", `Bearer ${techToken}`)
      .send({ machineId, description: "Retry test" });
    const entryId = start.body.data.id;

    await request(app)
      .post(`/api/v1/time-entries/${entryId}/stop`)
      .set("Authorization", `Bearer ${techToken}`)
      .send({ endTime: futureEndTime() });

    const submit = await request(app)
      .post(`/api/v1/time-entries/${entryId}/submit`)
      .set("Authorization", `Bearer ${techToken}`);
    expect(submit.status).toBe(200);
    expect(submit.body.data.status).toBe("submitted");

    const first = await processEmailOutbox(10);
    expect(first.failed).toBeGreaterThanOrEqual(1);
    expect(calls).toBeGreaterThanOrEqual(1);

    let row = await prisma.emailOutbox.findFirst({
      where: { companyId, entityId: entryId, recipientEmail: "retry@example.com" },
    });
    expect(row.status).toBe("failed");
    expect(row.lastError).toMatch(/SMTP down/);
    expect(row.attemptCount).toBeGreaterThanOrEqual(1);

    // Make due for retry
    await prisma.emailOutbox.update({
      where: { id: row.id },
      data: { scheduledAt: new Date(Date.now() - 1000) },
    });

    const second = await processEmailOutbox(10);
    expect(second.failed).toBeGreaterThanOrEqual(1);
    expect(calls).toBeGreaterThanOrEqual(2);

    row = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
    expect(row.attemptCount).toBeGreaterThanOrEqual(2);
  });

  test("email outbox list is tenant scoped for admin", async () => {
    const res = await request(app)
      .get("/api/v1/email-outbox")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.every((r) => !r.recipientEmail?.includes("@other.local"))).toBe(true);
  });

  test("concurrent claimDueEmails never double-claims the same row", async () => {
    await prisma.emailOutbox.deleteMany({ where: { companyId } });

    const created = [];
    for (let i = 0; i < 8; i += 1) {
      created.push(
        await prisma.emailOutbox.create({
          data: {
            companyId,
            notificationType: NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED,
            entityType: "time_entry",
            entityId: null,
            recipientEmail: `concurrent-${i}@example.com`,
            subject: `Concurrent ${i}`,
            bodyText: "body",
            status: "pending",
            scheduledAt: new Date(Date.now() - 1000),
            maxAttempts: 3,
            idempotencyKey: `concurrent-claim-${companyId}-${Date.now()}-${i}`,
          },
        })
      );
    }

    const [batchA, batchB] = await Promise.all([
      claimDueEmails(8),
      claimDueEmails(8),
    ]);

    const idsA = batchA.map((r) => r.id);
    const idsB = batchB.map((r) => r.id);
    const overlap = idsA.filter((id) => idsB.includes(id));
    expect(overlap).toEqual([]);
    expect(new Set([...idsA, ...idsB]).size).toBe(created.length);
    expect(idsA.length + idsB.length).toBe(created.length);

    const processing = await prisma.emailOutbox.findMany({
      where: { id: { in: created.map((r) => r.id) } },
    });
    expect(processing.every((r) => r.status === "processing")).toBe(true);
    expect(processing.every((r) => r.attemptCount === 1)).toBe(true);
  });

  test("exhausted stale processing is failed without provider call and visible to admin", async () => {
    let providerCalls = 0;
    setEmailProviderForTests({
      name: "counting",
      async send() {
        providerCalls += 1;
        return { messageId: "should-not-send" };
      },
    });

    const row = await prisma.emailOutbox.create({
      data: {
        companyId,
        notificationType: NOTIFICATION_TYPES.TIME_ENTRY_SUBMITTED,
        entityType: "time_entry",
        entityId: null,
        recipientEmail: "exhausted@example.com",
        subject: "Exhausted stale",
        bodyText: "body",
        status: "processing",
        // Already used all attempts; crash left it processing.
        attemptCount: 3,
        maxAttempts: 3,
        scheduledAt: new Date(Date.now() - 60_000),
        updatedAt: new Date(Date.now() - 60 * 60 * 1000),
        lastError: "Recovered from interrupted send (stale processing)",
        idempotencyKey: `exhausted-stale-${companyId}-${Date.now()}`,
      },
    });

    // Temporarily shorten stale window via direct claim eligibility (updatedAt already old).
    const result = await processEmailOutbox(10);
    expect(providerCalls).toBe(0);
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const fresh = await prisma.emailOutbox.findUnique({ where: { id: row.id } });
    expect(fresh.status).toBe("failed");
    expect(fresh.attemptCount).toBe(4); // reclaim incremented
    expect(fresh.lastError).toMatch(/Max attempts exceeded|interrupted send/i);

    const audit = await prisma.auditLog.findFirst({
      where: {
        companyId,
        entityType: "email_outbox",
        entityId: row.id,
        action: "status_change",
      },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();

    const list = await request(app)
      .get("/api/v1/email-outbox")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    expect(list.body.data.some((r) => r.id === row.id && r.status === "failed")).toBe(true);
  });
});
