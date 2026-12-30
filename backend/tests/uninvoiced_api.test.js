const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Uninvoiced overview and reminders (integration)", () => {
  let app;
  let prisma;
  let sign;
  let runRemindersForCompany;
  let A;
  const companies = [];

  const api = (method, path, token) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const addUser = async (companyId, role, extra = {}) => {
    const user = await prisma.user.create({
      data: {
        companyId,
        email: extra.email || `${crypto.randomUUID()}@example.test`,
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
      data: { name: `Uninvoiced ${label}`, slug: `uninvoiced-${crypto.randomUUID()}`, timezone: "UTC" },
    });
    companies.push(company.id);
    const leaderRole = await prisma.role.create({ data: { companyId: company.id, code: "leader", name: "leader" } });
    const financeRole = await prisma.role.create({ data: { companyId: company.id, code: "finance", name: "finance" } });
    const techRole = await prisma.role.create({ data: { companyId: company.id, code: "technician", name: "technician" } });
    const customerRole = await prisma.role.create({ data: { companyId: company.id, code: "customer", name: "customer" } });
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}`, email: `admin-${label}@example.test` });
    const leader = await addUser(company.id, leaderRole, { fullName: `Leader ${label}` });
    const finance = await addUser(company.id, financeRole, { fullName: `Finance ${label}` });
    const tech = await addUser(company.id, techRole, { fullName: `Tech ${label}` });
    const customerUser = await addUser(company.id, customerRole, {
      fullName: `Kundebruger ${label}`,
      email: `kunde-${label}@example.test`,
    });
    const customer = await prisma.customer.create({
      data: { companyId: company.id, name: `Fiktiv kunde ${label}`, email: `kunde-${label}@customer.test` },
    });
    return { company, admin, leader, finance, tech, customerUser, customer };
  };

  const approvedEntry = async (tenantRow, extra = {}) => {
    const start = extra.startTime || new Date("2026-06-01T08:00:00.000Z");
    const minutes = extra.durationMinutes ?? 90;
    return prisma.timeEntry.create({
      data: {
        companyId: tenantRow.company.id,
        userId: extra.userId || tenantRow.tech.id,
        customerId: extra.customerId || tenantRow.customer.id,
        startTime: start,
        endTime: extra.endTime || new Date(start.getTime() + minutes * 60000),
        durationMinutes: minutes,
        billableMinutes: extra.billableMinutes ?? minutes,
        nonBillableMinutes: 0,
        hourlyRateInternal: extra.hourlyRateInternal ?? 245,
        hourlyRateCustomer: extra.hourlyRateCustomer ?? 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: "eligible",
        billingStatus: "unbilled",
        approvedAt: extra.approvedAt || new Date("2026-06-01T12:00:00.000Z"),
        description: extra.description || "Fiktiv godkendt tid",
      },
    });
  };

  beforeAll(async () => {
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    ({ issueTestAccessToken: sign } = require("./support/issueToken"));
    ({ runRemindersForCompany } = require("../src/services/uninvoicedOverviewService"));
    A = await tenant("A");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (companies.length) {
      const where = { companyId: { in: companies } };
      await prisma.$executeRawUnsafe("ALTER TABLE invoices DISABLE TRIGGER invoices_immutable");
      await prisma.$executeRawUnsafe("ALTER TABLE invoice_lines DISABLE TRIGGER invoice_lines_immutable");
      try {
        for (const model of [
          "uninvoicedReminder",
          "uninvoicedDelay",
          "emailOutbox",
          "auditLog",
          "authRefreshToken",
          "authSession",
          "billingAllocation",
          "billableItem",
          "invoiceLine",
          "invoice",
          "numberSequence",
          "jobAttempt",
          "job",
          "timeEntry",
          "customer",
          "userRole",
          "role",
          "user",
        ]) {
          await prisma[model].deleteMany({ where });
        }
        await prisma.company.deleteMany({ where: { id: { in: companies } } });
      } finally {
        await prisma.$executeRawUnsafe("ALTER TABLE invoices ENABLE TRIGGER invoices_immutable");
        await prisma.$executeRawUnsafe("ALTER TABLE invoice_lines ENABLE TRIGGER invoice_lines_immutable");
      }
    }
    await prisma.$disconnect();
  });

  test("overview totals match the open uninvoiced sources", async () => {
    const first = await approvedEntry(A, { description: "Fiktiv åben kilde 1", hourlyRateCustomer: 800, billableMinutes: 90 });
    const second = await approvedEntry(A, { description: "Fiktiv åben kilde 2", hourlyRateCustomer: 400, billableMinutes: 60 });
    const uninvoiced = await api("get", "/billing/uninvoiced", A.admin.jwt).expect(200);
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const open = uninvoiced.body.data;
    const expectedTotal = open.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    expect(overview.body.data.count).toBe(open.length);
    expect(Number(overview.body.data.totalAmount)).toBe(expectedTotal);
    expect(overview.body.data.items.map((row) => row.id).sort()).toEqual(open.map((row) => row.id).sort());
    expect(open.some((row) => row.source?.timeEntryId === first.id)).toBe(true);
    expect(open.some((row) => row.source?.timeEntryId === second.id)).toBe(true);

    const finance = await api("get", "/billing/uninvoiced-overview", A.finance.jwt);
    expect(finance.status).toBe(403);
    const tech = await api("get", "/billing/uninvoiced-overview", A.tech.jwt);
    expect(tech.status).toBe(403);
  });

  test("an invoiced source drops out of the overview", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv kilde til faktura" });
    const before = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = before.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const after = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    expect(after.body.data.items.find((row) => row.id === item.id)).toBeFalsy();
    const listed = await api("get", "/billing/uninvoiced", A.admin.jwt).expect(200);
    expect(listed.body.data.find((row) => row.id === item.id)).toBeFalsy();
    const expectedTotal = listed.body.data.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    expect(after.body.data.count).toBe(listed.body.data.length);
    expect(Number(after.body.data.totalAmount)).toBe(expectedTotal);
  });

  test("a delay reason is stored with actor and time, and a refused write leaves no success audit", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv forsinket kilde" });
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = overview.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    const refused = await api("post", `/billing/uninvoiced/${item.id}/delay`, A.tech.jwt).send({
      reason: "dispute",
      note: "Fiktiv note",
    });
    expect(refused.status).toBe(403);
    const refusedAudit = await prisma.auditLog.count({
      where: { companyId: A.company.id, entityType: "uninvoiced_delay", action: "create" },
    });
    expect(refusedAudit).toBe(0);
    expect(await prisma.uninvoicedDelay.count({ where: { companyId: A.company.id, sourceId: item.id } })).toBe(0);

    const saved = await api("post", `/billing/uninvoiced/${item.id}/delay`, A.admin.jwt).send({
      reason: "awaiting_customer_po",
      note: "Fiktiv PO mangler",
    });
    expect(saved.status).toBe(201);
    expect(saved.body.data.reason).toBe("awaiting_customer_po");
    expect(saved.body.data.actorUserId).toBe(A.admin.id);
    expect(saved.body.data.recordedAt).toBeTruthy();

    const stored = await prisma.uninvoicedDelay.findFirst({
      where: { companyId: A.company.id, sourceId: item.id },
    });
    expect(stored.reason).toBe("awaiting_customer_po");
    expect(stored.actorUserId).toBe(A.admin.id);
    expect(stored.recordedAt).toBeTruthy();

    const audit = await prisma.auditLog.findFirst({
      where: { companyId: A.company.id, entityType: "uninvoiced_delay", entityId: stored.id },
    });
    expect(audit).toBeTruthy();
    expect(audit.actorUserId).toBe(A.admin.id);
    expect(audit.details.reason).toBe("awaiting_customer_po");
    expect(JSON.stringify(audit.details)).not.toMatch(/password|token|cookie/i);

    const again = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const delayed = again.body.data.items.find((row) => row.id === item.id);
    expect(delayed.delay.reason).toBe("awaiting_customer_po");
    expect(delayed.delay.actorName).toBe(A.admin.fullName);
  });

  test("each reminder fires once and a second run sends nothing", async () => {
    const approvedAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const entry = await approvedEntry(A, {
      description: "Fiktiv gammel ufaktureret kilde",
      approvedAt,
      startTime: new Date(approvedAt.getTime() - 3 * 60 * 60 * 1000),
    });
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = overview.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    const first = await runRemindersForCompany(A.company.id, new Date());
    expect(first.sent).toBeGreaterThanOrEqual(3);
    const reminders = await prisma.uninvoicedReminder.findMany({
      where: { companyId: A.company.id, sourceId: item.id },
      orderBy: { thresholdDays: "asc" },
    });
    expect(reminders.map((row) => row.thresholdDays)).toEqual([3, 7, 14]);

    const mails = await prisma.emailOutbox.findMany({
      where: { companyId: A.company.id, notificationType: "uninvoiced_work_reminder", entityId: item.id },
    });
    expect(mails.length).toBeGreaterThanOrEqual(3);
    expect(mails.every((row) => row.recipientEmail !== A.customerUser.email)).toBe(true);
    expect(mails.every((row) => row.recipientEmail !== A.customer.email)).toBe(true);
    expect(mails.some((row) => row.recipientUserId === A.admin.id)).toBe(true);

    const second = await runRemindersForCompany(A.company.id, new Date());
    expect(second.sent).toBe(0);
    const remindersAgain = await prisma.uninvoicedReminder.count({
      where: { companyId: A.company.id, sourceId: item.id },
    });
    expect(remindersAgain).toBe(3);
    const mailsAgain = await prisma.emailOutbox.count({
      where: { companyId: A.company.id, notificationType: "uninvoiced_work_reminder", entityId: item.id },
    });
    expect(mailsAgain).toBe(mails.length);
  });

  const waitForLockWait = async () => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const rows = await prisma.$queryRaw`
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND pid <> pg_backend_pid()
        LIMIT 1
      `;
      if (rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for the source lock");
  };

  const reserveWhileLocked = async (item, hold) => {
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    let locked;
    const lockedReady = new Promise((resolve) => {
      locked = resolve;
    });
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM billable_items WHERE id = ${item.id}::uuid AND company_id = ${A.company.id}::uuid FOR UPDATE`;
        locked();
        await released;
        const invoice = await tx.invoice.create({
          data: {
            companyId: A.company.id,
            customerId: A.customer.id,
            createdByUserId: A.admin.id,
            kind: "invoice",
            status: "draft",
            issueDate: new Date("2026-06-20"),
            currency: "DKK",
            subtotalAmount: item.amount,
            taxAmount: 0,
            totalAmount: item.amount,
          },
        });
        const line = await tx.invoiceLine.create({
          data: {
            companyId: A.company.id,
            invoiceId: invoice.id,
            lineNumber: 1,
            description: item.description,
            quantity: item.quantity,
            unit: item.unit,
            unitPrice: item.unitPrice,
            discountAmount: 0,
            taxRate: 0,
            lineTotal: item.amount,
          },
        });
        await tx.billingAllocation.create({
          data: {
            companyId: A.company.id,
            billableItemId: item.id,
            invoiceLineId: line.id,
            quantity: item.quantity,
            amount: item.amount,
            exclusive: true,
          },
        });
      },
      { timeout: 20000 }
    );
    await lockedReady;
    const pending = Promise.resolve().then(hold);
    try {
      await waitForLockWait();
    } finally {
      release();
      await holder;
    }
    return pending;
  };

  test("a delay write refuses when the source is invoiced before the transaction re-check", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv kilde lukket før forsinkelse" });
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = overview.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    const refused = await reserveWhileLocked(item, () =>
      api("post", `/billing/uninvoiced/${item.id}/delay`, A.admin.jwt).send({
        reason: "dispute",
        note: "Fiktiv kapløb",
      })
    );
    expect(refused.status).toBe(409);
    expect(await prisma.uninvoicedDelay.count({ where: { companyId: A.company.id, sourceId: item.id } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { companyId: A.company.id, entityType: "uninvoiced_delay", action: "create", details: { path: ["sourceId"], equals: item.id } },
      })
    ).toBe(0);
  });

  test("a reminder write refuses when the source is invoiced before the transaction re-check", async () => {
    const approvedAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    const entry = await approvedEntry(A, {
      description: "Fiktiv kilde lukket før påmindelse",
      approvedAt,
      startTime: new Date(approvedAt.getTime() - 3 * 60 * 60 * 1000),
    });
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = overview.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    await reserveWhileLocked(item, () => runRemindersForCompany(A.company.id, new Date()));
    expect(await prisma.uninvoicedReminder.count({ where: { companyId: A.company.id, sourceId: item.id } })).toBe(0);
    expect(
      await prisma.emailOutbox.count({
        where: { companyId: A.company.id, notificationType: "uninvoiced_work_reminder", entityId: item.id },
      })
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { companyId: A.company.id, entityType: "uninvoiced_reminder", action: "create", details: { path: ["sourceId"], equals: item.id } },
      })
    ).toBe(0);
  });

  test("a source invoiced before a reminder is due does not get that reminder", async () => {
    const approvedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const entry = await approvedEntry(A, {
      description: "Fiktiv kilde faktureret før påmindelse",
      approvedAt,
      startTime: new Date(approvedAt.getTime() - 2 * 60 * 60 * 1000),
    });
    const overview = await api("get", "/billing/uninvoiced-overview", A.admin.jwt).expect(200);
    const item = overview.body.data.items.find((row) => row.source?.timeEntryId === entry.id);
    expect(item).toBeTruthy();

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const later = new Date(Date.now() + 13 * 24 * 60 * 60 * 1000);
    await runRemindersForCompany(A.company.id, later);
    const reminders = await prisma.uninvoicedReminder.count({
      where: { companyId: A.company.id, sourceId: item.id },
    });
    expect(reminders).toBe(0);
    const mails = await prisma.emailOutbox.count({
      where: { companyId: A.company.id, notificationType: "uninvoiced_work_reminder", entityId: item.id },
    });
    expect(mails).toBe(0);
  });
});

describe("Uninvoiced overview database gate", () => {
  if (!RUN_DB_TESTS) {
    test.skip("skipped (set RUN_PHASE6A_DB_TESTS=true and configure DATABASE_URL/JWT_SECRET)", () => {});
  } else {
    test("database tests are enabled", () => {
      expect(RUN_DB_TESTS).toBe(true);
    });
  }
});
