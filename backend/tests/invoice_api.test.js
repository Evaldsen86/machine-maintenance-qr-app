const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Invoice API (integration)", () => {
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
      data: { name: `Invoice ${label}`, slug: `invoice-${crypto.randomUUID()}`, timezone: "UTC" },
    });
    companies.push(company.id);
    const leaderRole = await prisma.role.create({ data: { companyId: company.id, code: "leader", name: "leader" } });
    const financeRole = await prisma.role.create({ data: { companyId: company.id, code: "finance", name: "finance" } });
    const techRole = await prisma.role.create({ data: { companyId: company.id, code: "technician", name: "technician" } });
    const warehouseRole = await prisma.role.create({ data: { companyId: company.id, code: "lagermand", name: "lagermand" } });
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const leader = await addUser(company.id, leaderRole, { fullName: `Leader ${label}` });
    const finance = await addUser(company.id, financeRole, { fullName: `Finance ${label}` });
    const tech = await addUser(company.id, techRole, { fullName: `Tech ${label}` });
    const warehouse = await addUser(company.id, warehouseRole, { fullName: `Warehouse ${label}` });
    const customer = await prisma.customer.create({
      data: { companyId: company.id, name: `Fiktiv kunde ${label}` },
    });
    return { company, admin, leader, finance, tech, warehouse, customer };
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

  const uninvoicedFor = async (token, timeEntryId) => {
    const res = await api("get", "/billing/uninvoiced", token);
    expect(res.status).toBe(200);
    return res.body.data.find((row) => row.source?.timeEntryId === timeEntryId || row.source?.sourceId === timeEntryId);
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
      await prisma.$executeRawUnsafe('ALTER TABLE invoices DISABLE TRIGGER invoices_immutable');
      await prisma.$executeRawUnsafe('ALTER TABLE invoice_lines DISABLE TRIGGER invoice_lines_immutable');
      await prisma.$executeRawUnsafe('ALTER TABLE payroll_export_lines DISABLE TRIGGER payroll_export_lines_immutable');
      await prisma.$executeRawUnsafe('ALTER TABLE payroll_exports DISABLE TRIGGER payroll_exports_immutable');
      await prisma.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only');
      try {
        for (const model of [
          "auditLog",
          "authRefreshToken",
          "authSession",
          "billingAllocation",
          "billableItem",
          "invoiceTimeLine",
          "payrollExportLine",
          "financialAdjustment",
          "invoiceLine",
          "invoice",
          "payrollExport",
          "payrollPeriod",
          "inventorySaleLine",
          "stockMovement",
          "timeEntryPart",
          "timeEntry",
          "rateCard",
          "machine",
          "inventoryPart",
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
        await prisma.$executeRawUnsafe('ALTER TABLE invoices ENABLE TRIGGER invoices_immutable');
        await prisma.$executeRawUnsafe('ALTER TABLE invoice_lines ENABLE TRIGGER invoice_lines_immutable');
        await prisma.$executeRawUnsafe('ALTER TABLE payroll_export_lines ENABLE TRIGGER payroll_export_lines_immutable');
        await prisma.$executeRawUnsafe('ALTER TABLE payroll_exports ENABLE TRIGGER payroll_exports_immutable');
        await prisma.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only');
      }
    }
    await prisma.$disconnect();
  });

  test("each invoice line links to its source and the same source cannot be billed twice", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv fakturerbar tid" });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(item).toBeTruthy();
    expect(item.source.sourceId).toBe(entry.id);

    const draft = await api("post", "/invoices/drafts", A.leader.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    expect(draft.body.data.status).toBe("draft");
    expect(draft.body.data.invoiceNumber).toBeFalsy();
    expect(draft.body.data.items).toHaveLength(1);
    expect(draft.body.data.items[0].timeEntryId).toBe(entry.id);
    expect(draft.body.data.items[0].source.sourceId).toBe(entry.id);
    expect(Number(draft.body.data.total)).toBe(1200);

    const again = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(again.status).toBe(409);

    const source = await api("get", `/billing/sources/time/${entry.id}`, A.admin.jwt);
    expect(source.status).toBe(200);
    expect(source.body.data.invoices.map((row) => row.invoiceId)).toContain(draft.body.data.id);

    const trace = await api("get", `/invoices/${draft.body.data.id}/trace`, A.admin.jwt);
    expect(trace.status).toBe(200);
    expect(trace.body.data.sources[0].sourceId).toBe(entry.id);
  });

  test("a finalized invoice cannot be edited and gets a number", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv tid til færdiggørelse", durationMinutes: 60, billableMinutes: 60 });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);

    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(finalized.body.data.status).toBe("finalized");
    expect(finalized.body.data.invoiceNumber).toMatch(/^F-/);

    const patch = await api("patch", `/invoices/${draft.body.data.id}`, A.admin.jwt).send({ notes: "må ikke ændres" });
    expect(patch.status).toBe(409);

    await expect(
      prisma.invoice.update({
        where: { id: draft.body.data.id },
        data: { notes: "direkte rettelse" },
      })
    ).rejects.toThrow(/immutable/i);

    const stored = await prisma.timeEntry.findFirst({ where: { id: entry.id } });
    expect(stored.billingStatus).toBe("billed");
    expect(stored.payrollStatus).toBe("eligible");

    const leftover = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(leftover).toBeFalsy();
  });

  test("invoicing does not change payroll status and payroll export leaves billing status unchanged", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv tid løn og faktura", durationMinutes: 30, billableMinutes: 30 });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});

    const afterInvoice = await prisma.timeEntry.findFirst({ where: { id: entry.id } });
    expect(afterInvoice.payrollStatus).toBe("eligible");
    expect(afterInvoice.billingStatus).toBe("billed");

    const period = await api("post", "/payroll-periods", A.finance.jwt).send({
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
    });
    expect(period.status).toBe(201);
    const exportDraft = await api("post", "/payroll-exports", A.finance.jwt).send({ payrollPeriodId: period.body.data.id });
    expect(exportDraft.status).toBe(201);
    const added = await api("post", `/payroll-exports/${exportDraft.body.data.id}/lines`, A.finance.jwt).send({
      timeEntryIds: [entry.id],
    });
    expect(added.status).toBe(200);
    const finalizedExport = await api("post", `/payroll-exports/${exportDraft.body.data.id}/finalize`, A.finance.jwt).send({});
    expect(finalizedExport.status).toBe(200);

    const afterPayroll = await prisma.timeEntry.findFirst({ where: { id: entry.id } });
    expect(afterPayroll.payrollStatus).toBe("exported");
    expect(afterPayroll.billingStatus).toBe("billed");
  });

  test("another company cannot read or write invoices and technicians are denied", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv tenant tid", durationMinutes: 15, billableMinutes: 15 });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);

    const otherGet = await api("get", `/invoices/${draft.body.data.id}`, B.admin.jwt);
    expect(otherGet.status).toBe(404);
    const otherFinalize = await api("post", `/invoices/${draft.body.data.id}/finalize`, B.admin.jwt).send({});
    expect(otherFinalize.status).toBe(404);
    const otherList = await api("get", "/invoices", B.admin.jwt);
    expect(otherList.status).toBe(200);
    expect(otherList.body.data.map((row) => row.id)).not.toContain(draft.body.data.id);

    const techList = await api("get", "/invoices", A.tech.jwt);
    expect(techList.status).toBe(403);
    const financeList = await api("get", "/invoices", A.finance.jwt);
    expect(financeList.status).toBe(403);
  });

  test("cost amounts stay hidden from invoice roles that cannot already see them", async () => {
    const entry = await approvedEntry(A, {
      description: "Fiktiv tid med kostpris",
      durationMinutes: 20,
      billableMinutes: 20,
      hourlyRateInternal: 245,
    });
    const item = await uninvoicedFor(A.leader.jwt, entry.id);
    expect(item.unitCost).toBeUndefined();
    const adminItem = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(adminItem.unitCost).toBe(245);

    const draft = await api("post", "/invoices/drafts", A.leader.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    expect(draft.body.data.items[0].unitCost).toBeUndefined();
    const adminDraft = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(adminDraft.body.data.items[0].unitCost).toBe(245);
  });

  test("a stock movement cannot be billed twice", async () => {
    const created = await api("post", "/inventory", A.warehouse.jwt).send({
      name: "Fiktiv fakturadel",
      partNumber: `INV-${crypto.randomUUID().slice(0, 8)}`,
      quantity: 5,
      unitPrice: 100,
      purchasePrice: 40,
    });
    expect(created.status).toBe(201);
    const consumed = await api("post", `/inventory/${created.body.data.id}/consume`, A.warehouse.jwt).send({
      quantity: 1,
      sale: { unitSalePrice: 100, partName: "Fiktiv fakturadel", partNumber: created.body.data.partNumber, source: "direct" },
    });
    expect(consumed.status).toBe(200);
    const saleLineId = consumed.body.data.saleLine.id;

    const draft = await api("post", "/invoices/from-sale", A.warehouse.jwt).send({
      saleLineId,
      customerId: A.customer.id,
    });
    expect(draft.status).toBe(201);
    expect(draft.body.data.items[0].source.sourceType).toBe("material");
    expect(draft.body.data.items[0].source.stockMovementId).toBeTruthy();

    const again = await api("post", "/invoices/from-sale", A.admin.jwt).send({
      saleLineId,
      customerId: A.customer.id,
    });
    expect(again.status).toBe(409);

    const source = await api("get", `/billing/sources/sale/${saleLineId}`, A.admin.jwt);
    expect(source.status).toBe(200);
    expect(source.body.data.invoices.map((row) => row.invoiceId)).toContain(draft.body.data.id);
  });

  test("a credit note is required to correct a finalized invoice", async () => {
    const entry = await approvedEntry(A, { description: "Fiktiv tid til kreditnota", durationMinutes: 40, billableMinutes: 40 });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const credit = await api("post", `/invoices/${draft.body.data.id}/credit-notes`, A.admin.jwt).send({});
    expect(credit.status).toBe(201);
    expect(credit.body.data.kind).toBe("credit_note");
    expect(credit.body.data.creditsInvoiceId).toBe(draft.body.data.id);
    expect(credit.body.data.items[0].creditsInvoiceLineId).toBe(finalized.body.data.items[0].id);

    const finalizedCredit = await api("post", `/invoices/${credit.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalizedCredit.status).toBe(200);
    expect(finalizedCredit.body.data.invoiceNumber).toMatch(/^K-/);

    const original = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(original.body.data.status).toBe("finalized");
    expect(original.body.data.invoiceNumber).toBe(finalized.body.data.invoiceNumber);

    const reopened = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(reopened).toBeTruthy();
  });

  test("a partial credit note releases only the sources it still credits", async () => {
    const first = await approvedEntry(A, { description: "Fiktiv tid krediteres", durationMinutes: 30, billableMinutes: 30 });
    const second = await approvedEntry(A, { description: "Fiktiv tid bliver stående", durationMinutes: 45, billableMinutes: 45 });
    const firstItem = await uninvoicedFor(A.admin.jwt, first.id);
    const secondItem = await uninvoicedFor(A.admin.jwt, second.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({
      billableItemIds: [firstItem.id, secondItem.id],
    });
    expect(draft.status).toBe(201);
    expect(draft.body.data.items).toHaveLength(2);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);

    const credit = await api("post", `/invoices/${draft.body.data.id}/credit-notes`, A.admin.jwt).send({});
    expect(credit.status).toBe(201);
    expect(credit.body.data.items).toHaveLength(2);
    const creditedLine = credit.body.data.items.find((row) => row.timeEntryId === first.id);
    const keptLine = credit.body.data.items.find((row) => row.timeEntryId === second.id);
    expect(creditedLine).toBeTruthy();
    expect(keptLine).toBeTruthy();

    const removed = await api("delete", `/invoices/${credit.body.data.id}/lines/${keptLine.id}`, A.admin.jwt);
    expect(removed.status).toBe(409);

    await prisma.invoiceLine.delete({ where: { id: keptLine.id } });
    const reduced = await api("get", `/invoices/${credit.body.data.id}`, A.admin.jwt);
    expect(reduced.body.data.items).toHaveLength(1);
    expect(reduced.body.data.items[0].creditsInvoiceLineId).toBe(creditedLine.creditsInvoiceLineId);

    const finalizedCredit = await api("post", `/invoices/${credit.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalizedCredit.status).toBe(200);

    const reopened = await uninvoicedFor(A.admin.jwt, first.id);
    expect(reopened).toBeTruthy();
    const stillBilled = await uninvoicedFor(A.admin.jwt, second.id);
    expect(stillBilled).toBeFalsy();
    const stored = await prisma.timeEntry.findFirst({ where: { id: second.id } });
    expect(stored.billingStatus).toBe("billed");
  });

  test("legacy invoiced time is not offered or billed again", async () => {
    const entry = await approvedEntry(A, {
      description: "Fiktiv allerede faktureret tid",
      durationMinutes: 90,
      billableMinutes: 90,
      billingStatus: "unbilled",
    });
    const legacy = await prisma.invoice.create({
      data: {
        companyId: A.company.id,
        customerId: A.customer.id,
        invoiceNumber: `LEG-${crypto.randomUUID().slice(0, 8)}`,
        status: "sent",
        issueDate: new Date("2026-06-01"),
        subtotalAmount: 1200,
        totalAmount: 1200,
      },
    });
    await prisma.invoiceTimeLine.create({
      data: {
        companyId: A.company.id,
        invoiceId: legacy.id,
        timeEntryId: entry.id,
        lineNumber: 1,
        description: "Fiktiv allerede faktureret tid",
        hours: 1.5,
        hourlyRate: 800,
        lineTotal: 1200,
      },
    });

    const offered = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(offered).toBeFalsy();

    const item = await prisma.billableItem.create({
      data: {
        companyId: A.company.id,
        sourceType: "time",
        timeEntryId: entry.id,
        customerId: A.customer.id,
        quantity: 90,
        unit: "minute",
        unitPrice: 800,
        amount: 1200,
        description: "Fiktiv allerede faktureret tid",
      },
    });
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(409);
    const again = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(again).toBeFalsy();
  });

  test("each sale line invoices its own stock movement", async () => {
    const created = await api("post", "/inventory", A.warehouse.jwt).send({
      name: "Fiktiv dobbeltsalg",
      partNumber: `SAL-${crypto.randomUUID().slice(0, 8)}`,
      quantity: 4,
      unitPrice: 100,
      purchasePrice: 40,
    });
    expect(created.status).toBe(201);
    const firstSale = await api("post", `/inventory/${created.body.data.id}/consume`, A.warehouse.jwt).send({
      quantity: 1,
      sale: { unitSalePrice: 100, partName: "Fiktiv dobbeltsalg", partNumber: created.body.data.partNumber, source: "direct" },
    });
    const secondSale = await api("post", `/inventory/${created.body.data.id}/consume`, A.warehouse.jwt).send({
      quantity: 1,
      sale: { unitSalePrice: 250, partName: "Fiktiv dobbeltsalg", partNumber: created.body.data.partNumber, source: "direct" },
    });
    expect(firstSale.status).toBe(200);
    expect(secondSale.status).toBe(200);

    const firstRow = await prisma.inventorySaleLine.findFirst({ where: { id: firstSale.body.data.saleLine.id } });
    const secondRow = await prisma.inventorySaleLine.findFirst({ where: { id: secondSale.body.data.saleLine.id } });
    expect(firstRow.stockMovementId).toBeTruthy();
    expect(secondRow.stockMovementId).toBeTruthy();
    expect(firstRow.stockMovementId).not.toBe(secondRow.stockMovementId);

    const firstDraft = await api("post", "/invoices/from-sale", A.warehouse.jwt).send({
      saleLineId: firstRow.id,
      customerId: A.customer.id,
    });
    const secondDraft = await api("post", "/invoices/from-sale", A.admin.jwt).send({
      saleLineId: secondRow.id,
      customerId: A.customer.id,
    });
    expect(firstDraft.status).toBe(201);
    expect(secondDraft.status).toBe(201);
    expect(firstDraft.body.data.items[0].source.stockMovementId).toBe(firstRow.stockMovementId);
    expect(secondDraft.body.data.items[0].source.stockMovementId).toBe(secondRow.stockMovementId);
    expect(Number(firstDraft.body.data.total)).toBe(100);
    expect(Number(secondDraft.body.data.total)).toBe(250);

    const firstSource = await api("get", `/billing/sources/sale/${firstRow.id}`, A.admin.jwt);
    const secondSource = await api("get", `/billing/sources/sale/${secondRow.id}`, A.admin.jwt);
    expect(firstSource.status).toBe(200);
    expect(secondSource.status).toBe(200);
    expect(firstSource.body.data.invoices.map((row) => row.invoiceId)).toEqual([firstDraft.body.data.id]);
    expect(secondSource.body.data.invoices.map((row) => row.invoiceId)).toEqual([secondDraft.body.data.id]);
  });

  test("two part rows for the same inventory part bill the full consumed quantity once", async () => {
    const created = await api("post", "/inventory", A.warehouse.jwt).send({
      name: "Fiktiv dobbeltlinje",
      partNumber: `ROW-${crypto.randomUUID().slice(0, 8)}`,
      quantity: 10,
      unitPrice: 100,
      purchasePrice: 40,
    });
    expect(created.status).toBe(201);
    const entry = await approvedEntry(A, {
      description: "Fiktiv tid med to ens reservedele",
      durationMinutes: 30,
      billableMinutes: 30,
    });
    await prisma.timeEntryPart.createMany({
      data: [
        {
          companyId: A.company.id,
          timeEntryId: entry.id,
          inventoryPartId: created.body.data.id,
          name: "Fiktiv dobbeltlinje",
          partNumber: created.body.data.partNumber,
          quantity: 1,
          unitPrice: 100,
          lineTotal: 100,
        },
        {
          companyId: A.company.id,
          timeEntryId: entry.id,
          inventoryPartId: created.body.data.id,
          name: "Fiktiv dobbeltlinje",
          partNumber: created.body.data.partNumber,
          quantity: 2,
          unitPrice: 100,
          lineTotal: 200,
        },
      ],
    });
    const movement = await prisma.stockMovement.create({
      data: {
        companyId: A.company.id,
        inventoryPartId: created.body.data.id,
        type: "consumption",
        quantityDelta: -3,
        quantityAfter: 7,
        unitCost: 40,
        sourceType: "time_entry",
        sourceId: entry.id,
      },
    });

    const uninvoiced = await api("get", "/billing/uninvoiced", A.admin.jwt);
    expect(uninvoiced.status).toBe(200);
    const material = uninvoiced.body.data.find((row) => row.source?.stockMovementId === movement.id);
    expect(material).toBeTruthy();
    expect(Number(material.quantity)).toBe(3);
    expect(Number(material.amount)).toBe(300);
    const sameMovement = uninvoiced.body.data.filter((row) => row.source?.stockMovementId === movement.id);
    expect(sameMovement).toHaveLength(1);

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [material.id] });
    expect(draft.status).toBe(201);
    expect(draft.body.data.items[0].source.stockMovementId).toBe(movement.id);
    expect(Number(draft.body.data.items[0].quantity)).toBe(3);
    expect(Number(draft.body.data.total)).toBe(300);

    const again = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [material.id] });
    expect(again.status).toBe(409);
  });

  test("edited part quantities bill the consumption movements that were actually written", async () => {
    const created = await api("post", "/inventory", A.warehouse.jwt).send({
      name: "Fiktiv redigeret reservedel",
      partNumber: `EDIT-${crypto.randomUUID().slice(0, 8)}`,
      quantity: 10,
      unitPrice: 100,
      purchasePrice: 40,
    });
    expect(created.status).toBe(201);
    const machine = await prisma.machine.create({
      data: {
        companyId: A.company.id,
        name: "Fiktiv fakturamaskine",
        model: "Test",
        serialNumber: `INV-${crypto.randomUUID().slice(0, 8)}`,
      },
    });
    await prisma.rateCard.createMany({
      data: [
        {
          companyId: A.company.id,
          kind: "cost",
          userId: A.tech.id,
          hourlyRate: 245,
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          companyId: A.company.id,
          kind: "sale",
          customerId: A.customer.id,
          hourlyRate: 800,
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });

    const entryRes = await api("post", "/time-entries", A.tech.jwt).send({
      customerId: A.customer.id,
      machineId: machine.id,
      description: "Fiktiv tid med redigeret reservedel",
      startTime: "2026-06-16T08:00:00.000Z",
      endTime: "2026-06-16T09:00:00.000Z",
      parts: [
        {
          inventoryPartId: created.body.data.id,
          name: "Fiktiv redigeret reservedel",
          partNumber: created.body.data.partNumber,
          quantity: 1,
          unitPrice: 100,
        },
      ],
    });
    expect(entryRes.status).toBe(201);
    const entryId = entryRes.body.data.id;

    const patched = await api("patch", `/time-entries/${entryId}`, A.tech.jwt).send({
      description: "Fiktiv tid med redigeret reservedel",
      parts: [
        {
          inventoryPartId: created.body.data.id,
          name: "Fiktiv redigeret reservedel",
          partNumber: created.body.data.partNumber,
          quantity: 3,
          unitPrice: 100,
        },
      ],
    });
    expect(patched.status).toBe(200);

    const submitted = await api("post", `/time-entries/${entryId}/submit`, A.tech.jwt).send({});
    expect(submitted.status).toBe(200);
    const approved = await api("post", `/time-entries/${entryId}/approve`, A.leader.jwt).send({});
    expect(approved.status).toBe(200);

    const movements = await prisma.stockMovement.findMany({
      where: {
        companyId: A.company.id,
        inventoryPartId: created.body.data.id,
        sourceType: "time_entry",
        sourceId: entryId,
        type: "consumption",
      },
      orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }],
    });
    expect(movements.map((row) => Number(row.quantityDelta))).toEqual([-1, -2]);

    const uninvoiced = await api("get", "/billing/uninvoiced", A.admin.jwt);
    expect(uninvoiced.status).toBe(200);
    const materials = uninvoiced.body.data.filter((row) => row.source?.timeEntryId === entryId && row.source?.stockMovementId);
    expect(materials).toHaveLength(2);
    const billedQuantity = materials.reduce((sum, row) => sum + Number(row.quantity), 0);
    expect(billedQuantity).toBe(3);
    for (const row of materials) {
      const movement = movements.find((item) => item.id === row.source.stockMovementId);
      expect(movement).toBeTruthy();
      expect(Number(row.quantity)).toBe(Math.abs(Number(movement.quantityDelta)));
    }

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({
      billableItemIds: materials.map((row) => row.id),
    });
    expect(draft.status).toBe(201);
    const draftMaterials = draft.body.data.items.filter((row) => row.source?.stockMovementId);
    expect(draftMaterials.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(3);
    expect(draftMaterials.map((row) => row.source.stockMovementId).sort()).toEqual(movements.map((row) => row.id).sort());
    for (const line of draftMaterials) {
      const movement = movements.find((item) => item.id === line.source.stockMovementId);
      expect(Number(line.quantity)).toBe(Math.abs(Number(movement.quantityDelta)));
    }
  });

  test("an unallocated time item refreshes after an admin minute change", async () => {
    const entry = await approvedEntry(A, {
      description: "Fiktiv tid til minutændring",
      durationMinutes: 90,
      billableMinutes: 90,
    });
    const first = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(Number(first.quantity)).toBe(90);
    expect(Number(first.amount)).toBe(1200);

    const changed = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Fiktiv rettelse af fakturerbare minutter",
      billableMinutes: 60,
    });
    expect(changed.status).toBe(200);

    const refreshed = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(refreshed.id).toBe(first.id);
    expect(Number(refreshed.quantity)).toBe(60);
    expect(Number(refreshed.amount)).toBe(800);

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [refreshed.id] });
    expect(draft.status).toBe(201);
    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(Number(finalized.body.data.items[0].quantity)).toBe(60);
    expect(Number(finalized.body.data.items[0].lineTotal)).toBe(800);

    const later = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Fiktiv senere minutændring",
      billableMinutes: 30,
    });
    expect(later.status).toBe(409);
    const stored = await prisma.timeEntry.findUnique({ where: { id: entry.id } });
    expect(stored.billableMinutes).toBe(60);
    const invoice = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(invoice.status).toBe(200);
    expect(Number(invoice.body.data.items[0].quantity)).toBe(60);
    expect(Number(invoice.body.data.items[0].lineTotal)).toBe(800);
  });

  test("a deleted approved source cannot be drafted or finalized", async () => {
    const openEntry = await approvedEntry(A, {
      description: "Fiktiv tid der slettes før kladde",
      durationMinutes: 45,
      billableMinutes: 45,
    });
    const openItem = await uninvoicedFor(A.admin.jwt, openEntry.id);
    expect(openItem).toBeTruthy();

    const removedOpen = await api("delete", `/time-entries/${openEntry.id}`, A.admin.jwt).send({});
    expect(removedOpen.status).toBe(200);
    const afterDelete = await uninvoicedFor(A.admin.jwt, openEntry.id);
    expect(afterDelete).toBeFalsy();
    const refusedDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [openItem.id] });
    expect(refusedDraft.status).toBe(409);

    const draftedEntry = await approvedEntry(A, {
      description: "Fiktiv tid der slettes efter kladde",
      durationMinutes: 30,
      billableMinutes: 30,
    });
    const draftedItem = await uninvoicedFor(A.admin.jwt, draftedEntry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [draftedItem.id] });
    expect(draft.status).toBe(201);
    const removedDrafted = await api("delete", `/time-entries/${draftedEntry.id}`, A.admin.jwt).send({});
    expect(removedDrafted.status).toBe(200);
    const refusedFinalize = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(refusedFinalize.status).toBe(409);
    const stillDraft = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(stillDraft.body.data.status).toBe("draft");
    expect(stillDraft.body.data.invoiceNumber).toBeFalsy();
  });

  test("an unused direct sale with a stored movement can be invoiced once", async () => {
    const created = await api("post", "/inventory", A.warehouse.jwt).send({
      name: "Fiktivt ubrugt salg",
      partNumber: `SALE-${crypto.randomUUID().slice(0, 8)}`,
      quantity: 5,
      unitPrice: 150,
      purchasePrice: 60,
    });
    expect(created.status).toBe(201);
    const sale = await api("post", `/inventory/${created.body.data.id}/consume`, A.warehouse.jwt).send({
      quantity: 2,
      sale: {
        unitSalePrice: 150,
        partName: "Fiktivt ubrugt salg",
        partNumber: created.body.data.partNumber,
        source: "direct",
      },
    });
    expect(sale.status).toBe(200);
    const saleLine = await prisma.inventorySaleLine.findFirst({ where: { id: sale.body.data.saleLine.id } });
    expect(saleLine.stockMovementId).toBeTruthy();

    const uninvoiced = await api("get", "/billing/uninvoiced", A.admin.jwt);
    expect(uninvoiced.status).toBe(200);
    const listed = uninvoiced.body.data.find((row) => row.saleLineId === saleLine.id || row.source?.saleLineId === saleLine.id);
    expect(listed).toBeTruthy();
    expect(Number(listed.quantity)).toBe(2);
    expect(listed.source.stockMovementId).toBe(saleLine.stockMovementId);

    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({
      saleLineIds: [saleLine.id],
      customerName: "Fiktiv salgskunde",
    });
    expect(draft.status).toBe(201);
    expect(draft.body.data.items[0].source.stockMovementId).toBe(saleLine.stockMovementId);
    expect(Number(draft.body.data.items[0].quantity)).toBe(2);
    expect(Number(draft.body.data.total)).toBe(300);

    const again = await api("post", "/invoices/drafts", A.admin.jwt).send({
      saleLineIds: [saleLine.id],
      customerName: "Fiktiv salgskunde",
    });
    expect(again.status).toBe(409);

    const listedAgain = await api("get", "/billing/uninvoiced", A.admin.jwt);
    expect(listedAgain.body.data.find((row) => row.saleLineId === saleLine.id || row.source?.saleLineId === saleLine.id)).toBeFalsy();
  });

  test("zero billable minutes removes an unallocated time item from invoicing", async () => {
    const entry = await approvedEntry(A, {
      description: "Fiktiv tid der bliver ikke-fakturerbar",
      durationMinutes: 90,
      billableMinutes: 90,
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(item).toBeTruthy();

    const changed = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Fiktiv nulstilling af fakturerbare minutter",
      billableMinutes: 0,
    });
    expect(changed.status).toBe(200);

    const after = await uninvoicedFor(A.admin.jwt, entry.id);
    expect(after).toBeFalsy();
    const refused = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  test("a draft does not finalize stale billable minutes", async () => {
    const entry = await approvedEntry(A, {
      description: "Fiktiv tid med kladde før minutændring",
      durationMinutes: 90,
      billableMinutes: 90,
    });
    const item = await uninvoicedFor(A.admin.jwt, entry.id);
    const draft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [item.id] });
    expect(draft.status).toBe(201);
    expect(Number(draft.body.data.items[0].quantity)).toBe(90);

    const changed = await api("patch", `/time-entries/${entry.id}/admin`, A.admin.jwt).send({
      reason: "Fiktiv minutændring efter kladde",
      billableMinutes: 60,
    });
    expect(changed.status).toBe(200);

    const refreshed = await api("get", `/invoices/${draft.body.data.id}`, A.admin.jwt);
    expect(refreshed.status).toBe(200);
    expect(Number(refreshed.body.data.items[0].quantity)).toBe(60);
    expect(Number(refreshed.body.data.items[0].lineTotal)).toBe(800);

    const finalized = await api("post", `/invoices/${draft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(finalized.status).toBe(200);
    expect(Number(finalized.body.data.items[0].quantity)).toBe(60);
    expect(Number(finalized.body.data.items[0].lineTotal)).toBe(800);

    const zeroEntry = await approvedEntry(A, {
      description: "Fiktiv tid nulstillet efter kladde",
      durationMinutes: 45,
      billableMinutes: 45,
    });
    const zeroItem = await uninvoicedFor(A.admin.jwt, zeroEntry.id);
    const zeroDraft = await api("post", "/invoices/drafts", A.admin.jwt).send({ billableItemIds: [zeroItem.id] });
    expect(zeroDraft.status).toBe(201);
    const zeroed = await api("patch", `/time-entries/${zeroEntry.id}/admin`, A.admin.jwt).send({
      reason: "Fiktiv nulstilling efter kladde",
      billableMinutes: 0,
    });
    expect(zeroed.status).toBe(200);
    const refusedFinalize = await api("post", `/invoices/${zeroDraft.body.data.id}/finalize`, A.admin.jwt).send({});
    expect(refusedFinalize.status).toBe(409);
    const stillDraft = await api("get", `/invoices/${zeroDraft.body.data.id}`, A.admin.jwt);
    expect(stillDraft.body.data.status).toBe("draft");
    expect(stillDraft.body.data.invoiceNumber).toBeFalsy();
  });
});
