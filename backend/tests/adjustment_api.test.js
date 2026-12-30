const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Adjustment API (integration)", () => {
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
      data: { name: `Adjust ${label}`, slug: `adjust-${crypto.randomUUID()}`, timezone: "UTC" },
    });
    companies.push(company.id);
    const financeRole = await prisma.role.create({ data: { companyId: company.id, code: "finance", name: "finance" } });
    const techRole = await prisma.role.create({ data: { companyId: company.id, code: "technician", name: "technician" } });
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const finance = await addUser(company.id, financeRole, { fullName: `Finance ${label}` });
    const tech = await addUser(company.id, techRole, { fullName: `Tech ${label}` });
    const customer = await prisma.customer.create({
      data: { companyId: company.id, name: `Fiktiv kunde ${label}` },
    });
    return { company, admin, finance, tech, customer };
  };

  const approvedEntry = async (tenantRow, extra = {}) => {
    const start = extra.startTime || new Date("2026-06-15T08:00:00.000Z");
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
        hourlyRateInternal: extra.hourlyRateInternal ?? 240,
        hourlyRateCustomer: extra.hourlyRateCustomer ?? 800,
        status: "approved",
        approvalStatus: "approved",
        payrollStatus: extra.payrollStatus || "eligible",
        billingStatus: extra.billingStatus || "unbilled",
        approvedAt: new Date("2026-06-15T12:00:00.000Z"),
        description: extra.description || "Fiktiv godkendt tid",
      },
    });
  };

  const finalizePayroll = async (token, entry, periodStart, periodEnd) => {
    const period = await api("post", "/payroll-periods", token).send({ periodStart, periodEnd });
    expect(period.status).toBe(201);
    const draft = await api("post", "/payroll-exports", token).send({ payrollPeriodId: period.body.data.id });
    expect(draft.status).toBe(201);
    const added = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, token).send({
      timeEntryIds: [entry.id],
    });
    expect(added.status).toBe(200);
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, token).send({});
    expect(finalized.status).toBe(200);
    return { period: period.body.data, exportRow: finalized.body.data };
  };

  const uninvoicedFor = async (token, timeEntryId) => {
    const res = await api("get", "/billing/uninvoiced", token);
    expect(res.status).toBe(200);
    return res.body.data.find((row) => row.source?.timeEntryId === timeEntryId && !row.adjustmentId);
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
      await prisma.$executeRawUnsafe("ALTER TABLE invoices DISABLE TRIGGER invoices_immutable");
      await prisma.$executeRawUnsafe("ALTER TABLE invoice_lines DISABLE TRIGGER invoice_lines_immutable");
      await prisma.$executeRawUnsafe("ALTER TABLE payroll_export_lines DISABLE TRIGGER payroll_export_lines_immutable");
      await prisma.$executeRawUnsafe("ALTER TABLE payroll_exports DISABLE TRIGGER payroll_exports_immutable");
      try {
        for (const model of [
          "auditLog",
          "billingAllocation",
          "billableItem",
          "payrollExportLine",
          "financialAdjustment",
          "invoiceLine",
          "invoice",
          "payrollExport",
          "payrollPeriod",
          "timeEntry",
          "numberSequence",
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
        await prisma.$executeRawUnsafe("ALTER TABLE payroll_export_lines ENABLE TRIGGER payroll_export_lines_immutable");
        await prisma.$executeRawUnsafe("ALTER TABLE payroll_exports ENABLE TRIGGER payroll_exports_immutable");
      }
    }
    await prisma.$disconnect();
  });

  test("original payroll export stays unchanged after an adjustment", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-04-08T08:00:00.000Z"),
      durationMinutes: 90,
      description: "Fiktiv eksporteret tid",
    });
    const { exportRow } = await finalizePayroll(A.admin.jwt, entry, "2026-04-01", "2026-04-30");
    const originalMinutes = exportRow.totalMinutes;
    const originalAmount = exportRow.totalAmount;
    const originalChecksum = exportRow.fileChecksum;
    const originalLineMinutes = exportRow.lines[0].minutes;

    const adjusted = await api("post", "/financial-adjustments", A.finance.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      kind: "correction",
      correctedMinutes: 60,
      reason: "Fiktiv rettelse efter løneksport",
    });
    expect(adjusted.status).toBe(201);

    const storedExport = await api("get", `/payroll-exports/${exportRow.id}`, A.admin.jwt);
    expect(storedExport.status).toBe(200);
    expect(storedExport.body.data.totalMinutes).toBe(originalMinutes);
    expect(storedExport.body.data.totalAmount).toBe(originalAmount);
    expect(storedExport.body.data.fileChecksum).toBe(originalChecksum);
    expect(storedExport.body.data.lines[0].minutes).toBe(originalLineMinutes);

    const storedEntry = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(storedEntry.durationMinutes).toBe(90);
    expect(storedEntry.payrollStatus).toBe("adjusted");
  });

  test("adjustment stores reason, actor, and link", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-05-08T08:00:00.000Z"),
      durationMinutes: 80,
      description: "Fiktiv tid til justeringslink",
    });
    const { exportRow } = await finalizePayroll(A.admin.jwt, entry, "2026-05-01", "2026-05-31");
    const created = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 50,
      reason: "Fiktiv begrundelse til sporbarhed",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.reason).toBe("Fiktiv begrundelse til sporbarhed");
    expect(created.body.data.actorUserId).toBe(A.admin.id);
    expect(created.body.data.timeEntryId).toBe(entry.id);
    expect(created.body.data.payrollExportId).toBe(exportRow.id);
    expect(created.body.data.createdAt).toBeTruthy();

    const listed = await api("get", `/financial-adjustments?timeEntryId=${entry.id}`, A.finance.jwt);
    expect(listed.status).toBe(200);
    expect(listed.body.data[0].reason).toBe("Fiktiv begrundelse til sporbarhed");
    expect(listed.body.data[0].actorName).toBe(A.admin.fullName);
  });

  test("the same minutes cannot be exported twice", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-07-08T08:00:00.000Z"),
      durationMinutes: 70,
      description: "Fiktiv tid der ikke må eksporteres igen",
    });
    await finalizePayroll(A.admin.jwt, entry, "2026-07-01", "2026-07-31");
    const reversed = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      kind: "reversal",
      reason: "Fiktiv fuld tilbageførsel",
    });
    expect(reversed.status).toBe(201);
    expect(reversed.body.data.minutesDelta).toBe(-70);

    const later = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-07-08",
      periodEnd: "2026-07-08",
    });
    expect(later.status).toBe(409);

    const nextPeriod = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-08-01",
      periodEnd: "2026-08-31",
    });
    expect(nextPeriod.status).toBe(201);
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: nextPeriod.body.data.id });
    const again = await api("post", `/payroll-exports/${draft.body.data.id}/lines`, A.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(again.status).toBe(409);

    const added = await api("post", `/payroll-exports/${draft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [reversed.body.data.id],
    });
    expect(added.status).toBe(200);
    expect(added.body.data.lines[0].kind).toBe("adjustment");
    expect(added.body.data.lines[0].minutes).toBe(-70);
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const thirdPeriod = await api("post", "/payroll-periods", A.admin.jwt).send({
      periodStart: "2026-09-01",
      periodEnd: "2026-09-30",
    });
    const thirdDraft = await api("post", "/payroll-exports", A.admin.jwt).send({
      payrollPeriodId: thirdPeriod.body.data.id,
    });
    const secondAdjustment = await api("post", `/payroll-exports/${thirdDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [reversed.body.data.id],
    });
    expect(secondAdjustment.status).toBe(409);
    const originalAgain = await api("post", `/payroll-exports/${thirdDraft.body.data.id}/lines`, A.admin.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(originalAgain.status).toBe(409);
  });

  test("a finalized invoice stays unchanged after a correction", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-10-08T08:00:00.000Z"),
      durationMinutes: 45,
      billableMinutes: 45,
      description: "Fiktiv faktureret tid",
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    const originalNumber = finalized.body.data.invoiceNumber;
    const originalTotal = finalized.body.data.total;
    const originalQty = finalized.body.data.items[0].quantity;

    const credit = await api("post", `/invoices/${draft.body.data.id}/credit-notes`, A.admin.jwt).send({});
    expect(credit.status).toBe(201);
    const original = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(original.body.data.status).toBe("finalized");
    expect(original.body.data.invoiceNumber).toBe(originalNumber);
    expect(Number(original.body.data.total)).toBe(Number(originalTotal));
    expect(Number(original.body.data.items[0].quantity)).toBe(Number(originalQty));

    const billedEntry = await approvedEntry(A, {
      startTime: new Date("2026-10-09T08:00:00.000Z"),
      durationMinutes: 30,
      billableMinutes: 30,
      description: "Fiktiv faktureret tid til justering",
    });
    const billedItem = await uninvoicedFor(A.admin.jwt, billedEntry.id);
    const billedDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [billedItem.id] });
    const billedFinal = await api("post", `/invoices/${billedDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(billedFinal.status).toBe(200);
    const adjustment = await api("post", "/financial-adjustments", A.finance.jwt).send({
      timeEntryId: billedEntry.id,
      domain: "billing",
      correctedMinutes: 20,
      reason: "Fiktiv faktureringsrettelse",
    });
    expect(adjustment.status).toBe(201);
    expect(adjustment.body.data.invoiceId).toBe(billedDraft.body.data.id);
    const unchanged = await api("get", `/invoices/${billedDraft.body.data.id}`, A.admin.jwt);
    expect(unchanged.body.data.invoiceNumber).toBe(billedFinal.body.data.invoiceNumber);
    expect(Number(unchanged.body.data.total)).toBe(Number(billedFinal.body.data.total));
    expect(Number(unchanged.body.data.items[0].quantity)).toBe(30);
    const stored = await prisma.timeEntry.findUnique({ where: { id: billedEntry.id } });
    expect(stored.billableMinutes).toBe(30);
    expect(stored.payrollStatus).toBe("eligible");
  });

  test("a credited or adjusted source cannot be billed twice", async () => {
    const credited = await approvedEntry(A, {
      startTime: new Date("2026-11-08T08:00:00.000Z"),
      durationMinutes: 40,
      billableMinutes: 40,
      description: "Fiktiv krediteret tid",
    });
    const creditedItem = await uninvoicedFor(A.admin.jwt, credited.id);
    const creditedDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [creditedItem.id] });
    await api("post", `/invoices/${creditedDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    const stillCovered = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [creditedItem.id] });
    expect(stillCovered.status).toBe(409);

    const credit = await api("post", `/invoices/${creditedDraft.body.data.id}/credit-notes`, A.admin.jwt).send({});
    const finalizedCredit = await api("post", `/invoices/${credit.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalizedCredit.status).toBe(200);
    const reopened = await uninvoicedFor(A.admin.jwt, credited.id);
    expect(reopened).toBeTruthy();
    const rebilled = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [reopened.id] });
    expect(rebilled.status).toBe(201);
    const rebilledFinal = await api("post", `/invoices/${rebilled.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(rebilledFinal.status).toBe(200);
    const third = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [reopened.id] });
    expect(third.status).toBe(409);

    const adjusted = await approvedEntry(A, {
      startTime: new Date("2026-11-09T08:00:00.000Z"),
      durationMinutes: 50,
      billableMinutes: 50,
      description: "Fiktiv justeret faktureret tid",
    });
    const adjustedItem = await uninvoicedFor(A.admin.jwt, adjusted.id);
    const adjustedDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [adjustedItem.id] });
    await api("post", `/invoices/${adjustedDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    const billingAdjustment = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: adjusted.id,
      domain: "billing",
      kind: "reversal",
      reason: "Fiktiv faktureringstilbageførsel",
    });
    expect(billingAdjustment.status).toBe(201);
    const originalStillClosed = await uninvoicedFor(A.admin.jwt, adjusted.id);
    expect(originalStillClosed).toBeFalsy();
    const billedAgain = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [adjustedItem.id] });
    expect(billedAgain.status).toBe(409);

    const under = await approvedEntry(A, {
      startTime: new Date("2026-11-10T08:00:00.000Z"),
      durationMinutes: 60,
      billableMinutes: 60,
      description: "Fiktiv underfaktureret tid",
    });
    const underItem = await uninvoicedFor(A.admin.jwt, under.id);
    const underDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [underItem.id] });
    await api("post", `/invoices/${underDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    const underAdj = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: under.id,
      domain: "billing",
      correctedMinutes: 75,
      reason: "Fiktiv underfakturering",
    });
    expect(underAdj.status).toBe(201);
    const ready = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const delta = ready.body.data.find((row) => row.adjustmentId === underAdj.body.data.id);
    expect(delta).toBeTruthy();
    expect(Number(delta.quantity)).toBe(15);
    const originalReady = ready.body.data.find((row) => row.source?.timeEntryId === under.id && !row.adjustmentId);
    expect(originalReady).toBeFalsy();
    const deltaDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [delta.id] });
    expect(deltaDraft.status).toBe(201);
    const deltaAgain = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [delta.id] });
    expect(deltaAgain.status).toBe(409);
  });

  test("a technician cannot create a financial adjustment and another company cannot read it", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-12-08T08:00:00.000Z"),
      durationMinutes: 25,
      description: "Fiktiv tid til rollecheck",
    });
    await finalizePayroll(A.admin.jwt, entry, "2026-12-01", "2026-12-31");
    const refused = await api("post", "/financial-adjustments", A.tech.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 10,
      reason: "Tekniker må ikke justere",
    });
    expect(refused.status).toBe(403);

    const created = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 10,
      reason: "Fiktiv adminjustering",
    });
    expect(created.status).toBe(201);

    const foreign = await api("get", `/financial-adjustments/${created.body.data.id}`, B.admin.jwt);
    expect(foreign.status).toBe(404);
    const foreignCreate = await api("post", "/financial-adjustments", B.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 10,
      reason: "Fremmed virksomhed",
    });
    expect(foreignCreate.status).toBe(404);
  });

  test("a later correction uses the already corrected balance", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-01-08T08:00:00.000Z"),
      durationMinutes: 90,
      description: "Fiktiv tid til anden rettelse",
    });
    const { exportRow } = await finalizePayroll(A.admin.jwt, entry, "2026-01-01", "2026-01-31");
    const first = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 60,
      reason: "Første fiktive rettelse",
    });
    expect(first.status).toBe(201);
    expect(first.body.data.minutesDelta).toBe(-30);

    const second = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 50,
      reason: "Anden fiktive rettelse",
    });
    expect(second.status).toBe(201);
    expect(second.body.data.originalMinutes).toBe(60);
    expect(second.body.data.minutesDelta).toBe(-10);

    const later = await api("post", "/payroll-periods", A.admin.jwt).send({ periodStart: "2026-02-01", periodEnd: "2026-02-28" });
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: later.body.data.id });
    const added = await api("post", `/payroll-exports/${draft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [first.body.data.id, second.body.data.id],
    });
    expect(added.status).toBe(200);
    const finalized = await api("post", `/payroll-exports/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    const adjustmentMinutes = finalized.body.data.lines.reduce((sum, line) => sum + Number(line.minutes), 0);
    expect(adjustmentMinutes).toBe(-40);
    expect(90 + adjustmentMinutes).toBe(50);

    const storedExport = await api("get", `/payroll-exports/${exportRow.id}`, A.admin.jwt);
    expect(storedExport.body.data.totalMinutes).toBe(90);

    const billed = await approvedEntry(A, {
      startTime: new Date("2026-01-09T08:00:00.000Z"),
      durationMinutes: 60,
      billableMinutes: 60,
      description: "Fiktiv faktureret tid til anden forøgelse",
    });
    const item = await uninvoicedFor(A.admin.jwt, billed.id);
    const invoice = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    await api("post", `/invoices/${invoice.body.data.id}/finalize`, A.admin.jwt).send({});
    const increase = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: billed.id,
      domain: "billing",
      correctedMinutes: 75,
      reason: "Første fiktive forøgelse",
    });
    expect(increase.status).toBe(201);
    expect(increase.body.data.billingMinutesDelta).toBe(15);
    const again = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: billed.id,
      domain: "billing",
      correctedMinutes: 80,
      reason: "Anden fiktive forøgelse",
    });
    expect(again.status).toBe(201);
    expect(again.body.data.billingOriginalMinutes).toBe(75);
    expect(again.body.data.billingMinutesDelta).toBe(5);
    const ready = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const deltas = ready.body.data.filter((row) => row.source?.timeEntryId === billed.id && row.adjustmentId);
    expect(deltas.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(20);
  });

  test("a combined correction uses the billed minutes as the billing baseline", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-03-08T08:00:00.000Z"),
      durationMinutes: 120,
      billableMinutes: 60,
      description: "Fiktiv tid med forskellig løn og faktura",
    });
    await finalizePayroll(A.admin.jwt, entry, "2026-03-01", "2026-03-31");
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(Number(item.quantity)).toBe(60);
    const invoice = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    const finalized = await api("post", `/invoices/${invoice.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const adjusted = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      correctedMinutes: 90,
      reason: "Fiktiv fælles rettelse",
    });
    expect(adjusted.status).toBe(201);
    expect(adjusted.body.data.domain).toBe("both");
    expect(adjusted.body.data.originalMinutes).toBe(120);
    expect(adjusted.body.data.minutesDelta).toBe(-30);
    expect(adjusted.body.data.billingOriginalMinutes).toBe(60);
    expect(adjusted.body.data.billingMinutesDelta).toBe(30);

    const ready = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const delta = ready.body.data.find((row) => row.adjustmentId === adjusted.body.data.id);
    expect(delta).toBeTruthy();
    expect(Number(delta.quantity)).toBe(30);
    const original = await api("get", `/invoices/${invoice.body.data.id}`, A.admin.jwt);
    expect(Number(original.body.data.items[0].quantity)).toBe(60);
    expect(original.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);
  });

  test("a reserved payroll adjustment leaves the candidate list", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2025-11-08T08:00:00.000Z"),
      durationMinutes: 90,
      description: "Fiktiv tid til reserveret justering",
    });
    await finalizePayroll(A.admin.jwt, entry, "2025-11-01", "2025-11-30");
    const first = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 60,
      reason: "Fiktiv reserveret rettelse",
    });
    expect(first.status).toBe(201);
    const later = await api("post", "/payroll-periods", A.admin.jwt).send({ periodStart: "2025-12-01", periodEnd: "2025-12-31" });
    const draft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: later.body.data.id });
    const reserved = await api("post", `/payroll-exports/${draft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [first.body.data.id],
    });
    expect(reserved.status).toBe(200);

    const second = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 50,
      reason: "Fiktiv senere rettelse",
    });
    expect(second.status).toBe(201);
    const candidates = await api("get", "/financial-adjustments/payroll-candidates", A.admin.jwt);
    expect(candidates.status).toBe(200);
    const ids = candidates.body.data.map((row) => row.id);
    expect(ids).not.toContain(first.body.data.id);
    expect(ids).toContain(second.body.data.id);

    const added = await api("post", `/payroll-exports/${draft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [second.body.data.id],
    });
    expect(added.status).toBe(200);
  });

  test("a chosen invoice line is the only time entry corrected", async () => {
    const first = await approvedEntry(A, {
      startTime: new Date("2026-06-02T08:00:00.000Z"),
      durationMinutes: 40,
      billableMinutes: 40,
      description: "Fiktiv første fakturalinje",
    });
    const second = await approvedEntry(A, {
      startTime: new Date("2026-06-03T08:00:00.000Z"),
      durationMinutes: 50,
      billableMinutes: 50,
      description: "Fiktiv anden fakturalinje",
    });
    const firstItem = await uninvoicedFor(A.admin.jwt, first.id);
    const secondItem = await uninvoicedFor(A.admin.jwt, second.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({
      billableItemIds: [firstItem.id, secondItem.id],
    });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(finalized.body.data.items).toHaveLength(2);

    const chosen = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: second.id,
      domain: "billing",
      correctedMinutes: 35,
      reason: "Fiktiv rettelse af valgt linje",
    });
    expect(chosen.status).toBe(201);
    expect(chosen.body.data.timeEntryId).toBe(second.id);
    expect(chosen.body.data.invoiceId).toBe(draft.body.data.id);

    const firstAdjustments = await api("get", `/financial-adjustments?timeEntryId=${first.id}`, A.admin.jwt);
    const secondAdjustments = await api("get", `/financial-adjustments?timeEntryId=${second.id}`, A.admin.jwt);
    expect(firstAdjustments.body.data).toHaveLength(0);
    expect(secondAdjustments.body.data).toHaveLength(1);
    const stored = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(stored.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);
    expect(stored.body.data.items.map((line) => Number(line.quantity)).sort((a, b) => a - b)).toEqual([40, 50]);
  });

  test("a finalized time invoice leaves the original source uninvoiced no longer", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2026-06-04T08:00:00.000Z"),
      durationMinutes: 60,
      billableMinutes: 60,
      description: "Fiktiv tid der ikke må faktureres igen",
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const leftover = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(leftover).toBeFalsy();
    const second = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(second.status).toBe(409);

    const downward = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 30,
      reason: "Fiktiv nedadgående faktureringsrettelse",
    });
    expect(downward.status).toBe(201);
    const stillClosed = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(stillClosed).toBeFalsy();
    const again = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(again.status).toBe(409);
    const unchanged = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(unchanged.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);
    expect(Number(unchanged.body.data.items[0].quantity)).toBe(60);
  });

  test("a later payroll adjustment cannot be exported without every earlier unapplied adjustment", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2024-01-08T08:00:00.000Z"),
      durationMinutes: 90,
      description: "Fiktiv tid til senere lønrettelse",
    });
    const { exportRow } = await finalizePayroll(A.admin.jwt, entry, "2024-01-01", "2024-01-31");
    const first = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 60,
      reason: "Første fiktive lønrettelse",
    });
    expect(first.status).toBe(201);
    const second = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "payroll",
      correctedMinutes: 50,
      reason: "Anden fiktive lønrettelse",
    });
    expect(second.status).toBe(201);
    expect(second.body.data.originalMinutes).toBe(60);
    expect(second.body.data.minutesDelta).toBe(-10);

    const laterOnly = await api("post", "/payroll-periods", A.admin.jwt).send({ periodStart: "2024-02-01", periodEnd: "2024-02-29" });
    const laterDraft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: laterOnly.body.data.id });
    const onlySecond = await api("post", `/payroll-exports/${laterDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [second.body.data.id],
    });
    expect(onlySecond.status).toBe(409);
    const stillOriginal = await api("get", `/payroll-exports/${exportRow.id}`, A.admin.jwt);
    expect(stillOriginal.body.data.totalMinutes).toBe(90);

    const both = await api("post", `/payroll-exports/${laterDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [first.body.data.id, second.body.data.id],
    });
    expect(both.status).toBe(200);
    const finalized = await api("post", `/payroll-exports/${laterDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    const adjustmentMinutes = finalized.body.data.lines.reduce((sum, line) => sum + Number(line.minutes), 0);
    expect(adjustmentMinutes).toBe(-40);
    expect(90 + adjustmentMinutes).toBe(50);
    const originalAgain = await api("get", `/payroll-exports/${exportRow.id}`, A.admin.jwt);
    expect(originalAgain.body.data.totalMinutes).toBe(90);

    const reservedEntry = await approvedEntry(A, {
      startTime: new Date("2024-03-08T08:00:00.000Z"),
      durationMinutes: 90,
      description: "Fiktiv tid med reserveret første rettelse",
    });
    await finalizePayroll(A.admin.jwt, reservedEntry, "2024-03-01", "2024-03-31");
    const reservedFirst = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: reservedEntry.id,
      domain: "payroll",
      correctedMinutes: 60,
      reason: "Fiktiv reserveret første rettelse",
    });
    expect(reservedFirst.status).toBe(201);
    const holdPeriod = await api("post", "/payroll-periods", A.admin.jwt).send({ periodStart: "2024-04-01", periodEnd: "2024-04-30" });
    const holdDraft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: holdPeriod.body.data.id });
    const held = await api("post", `/payroll-exports/${holdDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [reservedFirst.body.data.id],
    });
    expect(held.status).toBe(200);
    const reservedSecond = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: reservedEntry.id,
      domain: "payroll",
      correctedMinutes: 50,
      reason: "Fiktiv senere rettelse mens første er reserveret",
    });
    expect(reservedSecond.status).toBe(201);
    const otherPeriod = await api("post", "/payroll-periods", A.admin.jwt).send({ periodStart: "2024-05-01", periodEnd: "2024-05-31" });
    const otherDraft = await api("post", "/payroll-exports", A.admin.jwt).send({ payrollPeriodId: otherPeriod.body.data.id });
    const split = await api("post", `/payroll-exports/${otherDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [reservedSecond.body.data.id],
    });
    expect(split.status).toBe(409);
    const together = await api("post", `/payroll-exports/${holdDraft.body.data.id}/adjustments`, A.admin.jwt).send({
      adjustmentIds: [reservedSecond.body.data.id],
    });
    expect(together.status).toBe(200);
    const reservedFinal = await api("post", `/payroll-exports/${holdDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(reservedFinal.status).toBe(200);
    const reservedNet = reservedFinal.body.data.lines.reduce((sum, line) => sum + Number(line.minutes), 0);
    expect(90 + reservedNet).toBe(50);
  });

  test("a later billing correction uses minutes actually billed", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2024-06-08T08:00:00.000Z"),
      durationMinutes: 60,
      billableMinutes: 60,
      hourlyRateCustomer: 800,
      description: "Fiktiv faktura 60 30 50",
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(Number(finalized.body.data.total)).toBe(800);

    const lower = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 30,
      reason: "Fiktiv faktureringsrettelse til 30",
    });
    expect(lower.status).toBe(201);
    const raise = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 50,
      reason: "Fiktiv faktureringsrettelse til 50",
    });
    expect(raise.status).toBe(201);
    expect(raise.body.data.billingOriginalMinutes).toBe(60);
    expect(raise.body.data.billingMinutesDelta).toBe(-10);

    const ready = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const extras = ready.body.data.filter((row) => row.source?.timeEntryId === entry.id && row.adjustmentId);
    expect(extras).toHaveLength(0);
    const original = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(original.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);
    expect(Number(original.body.data.total)).toBe(800);
    expect(Number(original.body.data.items[0].quantity)).toBe(60);

    const above = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 80,
      reason: "Fiktiv faktureringsrettelse til 80",
    });
    expect(above.status).toBe(201);
    expect(above.body.data.billingOriginalMinutes).toBe(60);
    expect(above.body.data.billingMinutesDelta).toBe(20);
    const readyAfter = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const extraMinutes = readyAfter.body.data
      .filter((row) => row.source?.timeEntryId === entry.id && row.adjustmentId)
      .reduce((sum, row) => sum + Number(row.quantity), 0);
    expect(extraMinutes).toBe(20);
  });

  test("a downward billing correction stops a reserved extra draft from finalizing", async () => {
    const entry = await approvedEntry(A, {
      startTime: new Date("2024-07-08T08:00:00.000Z"),
      durationMinutes: 60,
      billableMinutes: 60,
      hourlyRateCustomer: 800,
      description: "Fiktiv faktura med reserveret ekstra",
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const increase = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 75,
      reason: "Fiktiv forøgelse til 75",
    });
    expect(increase.status).toBe(201);
    const ready = await api("get", "/billing/uninvoiced", A.admin.jwt);
    const extra = ready.body.data.find((row) => row.adjustmentId === increase.body.data.id);
    expect(extra).toBeTruthy();
    expect(Number(extra.quantity)).toBe(15);
    const extraDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [extra.id] });
    expect(extraDraft.status).toBe(201);

    const downward = await api("post", "/financial-adjustments", A.admin.jwt).send({
      timeEntryId: entry.id,
      domain: "billing",
      correctedMinutes: 50,
      reason: "Fiktiv nedadgående rettelse til 50",
    });
    expect(downward.status).toBe(201);
    const finalizeExtra = await api("post", `/invoices/${extraDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalizeExtra.status).toBe(409);
    const reserved = await api("get", `/invoices/${extraDraft.body.data.id}`, A.admin.jwt);
    expect(reserved.body.data.status).toBe("draft");
    expect((reserved.body.data.items || []).reduce((sum, line) => sum + Number(line.quantity), 0)).toBe(0);

    const original = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(original.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);
    expect(Number(original.body.data.total)).toBe(800);
    expect(Number(original.body.data.items[0].quantity)).toBe(60);
  });
});
