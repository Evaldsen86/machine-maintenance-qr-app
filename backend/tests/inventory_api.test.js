const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Inventory API (integration)", () => {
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
      data: { name: `Inventory ${label}`, slug: `inventory-${crypto.randomUUID()}`, timezone: "UTC" },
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
    return { company, admin, leader, finance, tech, warehouse };
  };

  const createPart = async (token, extra = {}) => {
    const res = await api("post", "/inventory", token).send({
      name: extra.name || "Fiktiv oliefilter",
      partNumber: extra.partNumber || `OF-${crypto.randomUUID().slice(0, 8)}`,
      quantity: extra.quantity ?? 5,
      minQuantity: extra.minQuantity ?? 1,
      unit: "stk",
      unitPrice: extra.unitPrice ?? 120,
      purchasePrice: extra.purchasePrice ?? 80,
      marginPercent: extra.marginPercent ?? 50,
      location: extra.location || "A-12",
    });
    expect(res.status).toBe(201);
    return res.body.data;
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
      await prisma.$executeRawUnsafe('ALTER TABLE stock_movements DISABLE TRIGGER stock_movements_append_only');
      try {
        for (const model of [
          "auditLog",
          "authRefreshToken",
          "authSession",
          "inventorySaleLine",
          "inventoryReservation",
          "stockMovement",
          "timeEntryPart",
          "timeEntry",
          "inventoryPart",
          "userRole",
          "role",
          "user",
        ]) {
          await prisma[model].deleteMany({ where });
        }
        await prisma.company.deleteMany({ where: { id: { in: companies } } });
      } finally {
        await prisma.$executeRawUnsafe('ALTER TABLE stock_movements ENABLE TRIGGER stock_movements_append_only');
      }
    }
    await prisma.$disconnect();
  });

  test("creating a part with quantity writes a receipt movement", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 4, name: "Fiktiv rem" });
    expect(part.quantity).toBe(4);
    const movements = await api("get", `/inventory/movements?inventoryPartId=${part.id}`, A.warehouse.jwt);
    expect(movements.status).toBe(200);
    expect(movements.body.data).toHaveLength(1);
    expect(movements.body.data[0].type).toBe("receipt");
    expect(movements.body.data[0].quantityDelta).toBe(4);
    expect(movements.body.data[0].quantityAfter).toBe(4);
  });

  test("every quantity change has a movement", async () => {
    const part = await createPart(A.admin.jwt, { quantity: 10, name: "Fiktiv pakning" });
    const consumed = await api("post", `/inventory/${part.id}/consume`, A.admin.jwt).send({ quantity: 3 });
    expect(consumed.status).toBe(200);
    expect(consumed.body.data.part.quantity).toBe(7);

    const adjusted = await api("patch", `/inventory/${part.id}`, A.admin.jwt).send({ quantity: 9 });
    expect(adjusted.status).toBe(200);
    expect(adjusted.body.data.quantity).toBe(9);

    const returned = await api("post", `/inventory/${part.id}/change`, A.admin.jwt).send({ delta: -1 });
    expect(returned.status).toBe(200);
    expect(returned.body.data.quantity).toBe(10);

    const rows = await prisma.stockMovement.findMany({
      where: { companyId: A.company.id, inventoryPartId: part.id },
      orderBy: { occurredAt: "asc" },
    });
    expect(rows).toHaveLength(4);
    const sum = rows.reduce((total, row) => total + Number(row.quantityDelta), 0);
    const stored = await prisma.inventoryPart.findUnique({ where: { id: part.id } });
    expect(sum).toBe(Number(stored.quantityInStock));
    expect(rows.map((row) => row.type)).toEqual(["receipt", "consumption", "adjustment", "return"]);
  });

  test("two concurrent consumptions cannot both succeed when only one unit remains", async () => {
    const part = await createPart(A.admin.jwt, { quantity: 1, name: "Fiktiv sidste enhed" });
    const [first, second] = await Promise.all([
      api("post", `/inventory/${part.id}/consume`, A.admin.jwt).send({ quantity: 1 }),
      api("post", `/inventory/${part.id}/consume`, A.warehouse.jwt).send({ quantity: 1 }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const stored = await prisma.inventoryPart.findUnique({ where: { id: part.id } });
    expect(Number(stored.quantityInStock)).toBe(0);
    const movements = await prisma.stockMovement.findMany({
      where: { inventoryPartId: part.id, type: "consumption" },
    });
    expect(movements).toHaveLength(1);
  });

  test("a reservation reduces available stock and blocks oversell", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 5, name: "Fiktiv reservedel" });
    const reserved = await api("post", `/inventory/${part.id}/reservations`, A.warehouse.jwt).send({ quantity: 2 });
    expect(reserved.status).toBe(201);
    const listed = await api("get", `/inventory/${part.id}`, A.warehouse.jwt);
    expect(listed.body.data.quantity).toBe(5);
    expect(listed.body.data.quantityReserved).toBe(2);
    expect(listed.body.data.availableQuantity).toBe(3);

    const oversell = await api("post", `/inventory/${part.id}/consume`, A.warehouse.jwt).send({ quantity: 4 });
    expect(oversell.status).toBe(409);

    const ok = await api("post", `/inventory/${part.id}/consume`, A.warehouse.jwt).send({ quantity: 3 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.part.availableQuantity).toBe(0);
  });

  test("import accepts Danish decimal numbers", async () => {
    const imported = await api("post", "/inventory/import", A.finance.jwt).send({
      parts: [
        {
          name: "Fiktiv olie",
          partNumber: "OIL-12-5",
          quantity: "12,5",
          minQuantity: "1,5",
          purchasePrice: "1.234,50",
          unitPrice: "1.500,00",
          unit: "liter",
        },
      ],
    });
    expect(imported.status).toBe(201);
    expect(imported.body.data[0].quantity).toBe(12.5);
    expect(imported.body.data[0].minQuantity).toBe(1.5);
    expect(imported.body.data[0].purchasePrice).toBe(1234.5);
    const movements = await prisma.stockMovement.findMany({
      where: { inventoryPartId: imported.body.data[0].id },
    });
    expect(movements).toHaveLength(1);
    expect(Number(movements[0].quantityDelta)).toBe(12.5);
  });

  test("another company cannot read or write this company's stock", async () => {
    const part = await createPart(A.admin.jwt, { name: "Kun firma A" });
    const read = await api("get", `/inventory/${part.id}`, B.admin.jwt);
    expect(read.status).toBe(404);
    const write = await api("post", `/inventory/${part.id}/consume`, B.admin.jwt).send({ quantity: 1 });
    expect(write.status).toBe(404);
    const listed = await api("get", "/inventory", B.admin.jwt);
    expect(listed.body.data.find((row) => row.id === part.id)).toBeUndefined();
  });

  test("technicians can read stock without purchase prices", async () => {
    const part = await createPart(A.finance.jwt, { purchasePrice: 77, name: "Fiktiv sensor" });
    const techRead = await api("get", `/inventory/${part.id}`, A.tech.jwt);
    expect(techRead.status).toBe(200);
    expect(techRead.body.data.unitPrice).toBe(120);
    expect(techRead.body.data.purchasePrice).toBeUndefined();
    expect(techRead.body.data.marginPercent).toBeUndefined();

    const financeRead = await api("get", `/inventory/${part.id}`, A.finance.jwt);
    expect(financeRead.body.data.purchasePrice).toBe(77);

    const techCreate = await api("post", "/inventory", A.tech.jwt).send({
      name: "Må ikke oprette",
      partNumber: "NOPE-1",
      quantity: 1,
    });
    expect(techCreate.status).toBe(403);
  });

  test("concurrent reservation releases decrement reserved quantity once", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 5, name: "Fiktiv reservation" });
    const first = await api("post", `/inventory/${part.id}/reservations`, A.warehouse.jwt).send({ quantity: 2 });
    const second = await api("post", `/inventory/${part.id}/reservations`, A.warehouse.jwt).send({ quantity: 1 });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const [releaseA, releaseB] = await Promise.all([
      api("post", `/inventory/reservations/${first.body.data.id}/release`, A.warehouse.jwt).send({}),
      api("post", `/inventory/reservations/${first.body.data.id}/release`, A.admin.jwt).send({}),
    ]);
    const statuses = [releaseA.status, releaseB.status].sort();
    expect(statuses[0]).toBe(200);
    expect([404, 409]).toContain(statuses[1]);

    const listed = await api("get", `/inventory/${part.id}`, A.warehouse.jwt);
    expect(listed.body.data.quantityReserved).toBe(1);
    expect(listed.body.data.availableQuantity).toBe(4);
  });

  test("deleting a stopped time entry returns consumed stock once", async () => {
    const part = await createPart(A.admin.jwt, { quantity: 5, name: "Fiktiv reservedel til tid" });
    const started = await api("post", "/time-entries/start", A.tech.jwt).send({
      description: "Fiktiv tid med reservedel",
    });
    expect(started.status).toBe(201);
    const stopped = await api("post", `/time-entries/${started.body.data.id}/stop`, A.tech.jwt).send({
      parts: [
        {
          inventoryPartId: part.id,
          name: part.name,
          partNumber: part.partNumber,
          quantity: 2,
          unitPrice: part.unitPrice,
        },
      ],
    });
    expect(stopped.status).toBe(200);
    const afterStop = await api("get", `/inventory/${part.id}`, A.admin.jwt);
    expect(afterStop.body.data.quantity).toBe(3);

    const deleted = await api("delete", `/time-entries/${started.body.data.id}`, A.tech.jwt);
    expect(deleted.status).toBe(200);
    const afterDelete = await api("get", `/inventory/${part.id}`, A.admin.jwt);
    expect(afterDelete.body.data.quantity).toBe(5);
    const returns = await prisma.stockMovement.findMany({
      where: { inventoryPartId: part.id, type: "return" },
    });
    expect(returns).toHaveLength(1);
    expect(Number(returns[0].quantityDelta)).toBe(2);
  });

  test("stocktake accepts a Danish decimal quantity and writes a movement", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 10, name: "Fiktiv optælling" });
    const updated = await api("patch", `/inventory/${part.id}`, A.warehouse.jwt).send({ quantity: "12,5" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.quantity).toBe(12.5);
    const movements = await prisma.stockMovement.findMany({
      where: { inventoryPartId: part.id, type: "adjustment" },
    });
    expect(movements).toHaveLength(1);
    expect(Number(movements[0].quantityDelta)).toBe(2.5);
    expect(Number(movements[0].quantityAfter)).toBe(12.5);
  });

  test("listing and releasing a reservation updates available stock", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 6, name: "Fiktiv frigivelse" });
    const reserved = await api("post", `/inventory/${part.id}/reservations`, A.warehouse.jwt).send({ quantity: 2 });
    expect(reserved.status).toBe(201);
    const listed = await api("get", "/inventory/reservations", A.warehouse.jwt);
    expect(listed.status).toBe(200);
    expect(listed.body.data.some((row) => row.id === reserved.body.data.id && row.quantity === 2)).toBe(true);

    const released = await api("post", `/inventory/reservations/${reserved.body.data.id}/release`, A.warehouse.jwt).send({});
    expect(released.status).toBe(200);
    const after = await api("get", `/inventory/${part.id}`, A.warehouse.jwt);
    expect(after.body.data.quantityReserved).toBe(0);
    expect(after.body.data.availableQuantity).toBe(6);
    const remaining = await api("get", "/inventory/reservations", A.warehouse.jwt);
    expect(remaining.body.data.some((row) => row.id === reserved.body.data.id)).toBe(false);
  });

  test("offer consume is atomic and a retry does not consume twice", async () => {
    const first = await createPart(A.leader.jwt, { quantity: 4, name: "Fiktiv første tilbud" });
    const second = await createPart(A.leader.jwt, { quantity: 2, name: "Fiktiv anden tilbud" });
    const offerId = `offer-${crypto.randomUUID()}`;
    const failed = await api("post", "/inventory/consume-offer", A.leader.jwt).send({
      offerId,
      parts: [
        { inventoryPartId: first.id, quantity: 1, partName: first.name, partNumber: first.partNumber, unitSalePrice: 10 },
        { inventoryPartId: second.id, quantity: 99, partName: second.name, partNumber: second.partNumber, unitSalePrice: 10 },
      ],
    });
    expect(failed.status).toBe(409);
    const firstAfterFail = await api("get", `/inventory/${first.id}`, A.leader.jwt);
    const secondAfterFail = await api("get", `/inventory/${second.id}`, A.leader.jwt);
    expect(firstAfterFail.body.data.quantity).toBe(4);
    expect(secondAfterFail.body.data.quantity).toBe(2);
    const salesAfterFail = await api("get", "/inventory/sale-lines", A.leader.jwt);
    expect(salesAfterFail.body.data.some((line) => line.offerId === offerId)).toBe(false);

    const accepted = await api("post", "/inventory/consume-offer", A.leader.jwt).send({
      offerId,
      parts: [
        { inventoryPartId: first.id, quantity: 1, partName: first.name, partNumber: first.partNumber, unitSalePrice: 10 },
        { inventoryPartId: second.id, quantity: 1, partName: second.name, partNumber: second.partNumber, unitSalePrice: 10 },
      ],
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.alreadyConsumed).toBe(false);
    const retry = await api("post", "/inventory/consume-offer", A.leader.jwt).send({
      offerId,
      parts: [
        { inventoryPartId: first.id, quantity: 1, partName: first.name, partNumber: first.partNumber, unitSalePrice: 10 },
        { inventoryPartId: second.id, quantity: 1, partName: second.name, partNumber: second.partNumber, unitSalePrice: 10 },
      ],
    });
    expect(retry.status).toBe(200);
    expect(retry.body.data.alreadyConsumed).toBe(true);
    const firstAfterRetry = await api("get", `/inventory/${first.id}`, A.leader.jwt);
    const secondAfterRetry = await api("get", `/inventory/${second.id}`, A.leader.jwt);
    expect(firstAfterRetry.body.data.quantity).toBe(3);
    expect(secondAfterRetry.body.data.quantity).toBe(1);
  });

  test("an older parts revision cannot overwrite a newer time-entry patch", async () => {
    const part = await createPart(A.admin.jwt, { quantity: 10, name: "Fiktiv revisionsdel" });
    const started = await api("post", "/time-entries/start", A.tech.jwt).send({
      description: "Fiktiv revision af reservedele",
    });
    expect(started.status).toBe(201);
    const newer = await api("patch", `/time-entries/${started.body.data.id}`, A.tech.jwt).send({
      partsRevision: 2,
      parts: [{ inventoryPartId: part.id, name: part.name, partNumber: part.partNumber, quantity: 1, unitPrice: part.unitPrice }],
    });
    expect(newer.status).toBe(200);
    expect(newer.body.data.partsRevision).toBe(2);
    const older = await api("patch", `/time-entries/${started.body.data.id}`, A.tech.jwt).send({
      partsRevision: 1,
      parts: [{ inventoryPartId: part.id, name: part.name, partNumber: part.partNumber, quantity: 4, unitPrice: part.unitPrice }],
    });
    expect(older.status).toBe(200);
    expect(older.body.data.partsRevision).toBe(2);
    expect(Number(older.body.data.parts[0].quantity)).toBe(1);
    const entry = await api("get", `/time-entries/${started.body.data.id}`, A.tech.jwt);
    expect(entry.status).toBe(200);
    expect(entry.body.data.parts).toHaveLength(1);
    expect(Number(entry.body.data.parts[0].quantity)).toBe(1);
    const stock = await api("get", `/inventory/${part.id}`, A.admin.jwt);
    expect(stock.body.data.quantity).toBe(9);
    const stopped = await api("post", `/time-entries/${started.body.data.id}/stop`, A.tech.jwt).send({
      partsRevision: 3,
      parts: [{ inventoryPartId: part.id, name: part.name, partNumber: part.partNumber, quantity: 1, unitPrice: part.unitPrice }],
    });
    expect(stopped.status).toBe(200);
    const late = await api("patch", `/time-entries/${started.body.data.id}`, A.tech.jwt).send({
      partsRevision: 2,
      parts: [{ inventoryPartId: part.id, name: part.name, partNumber: part.partNumber, quantity: 4, unitPrice: part.unitPrice }],
    });
    expect(late.status).toBe(200);
    const afterLate = await api("get", `/inventory/${part.id}`, A.admin.jwt);
    expect(afterLate.body.data.quantity).toBe(9);
  });

  test("direct sale writes a consumption movement and a sale line", async () => {
    const part = await createPart(A.warehouse.jwt, { quantity: 6, name: "Fiktiv filter" });
    const sold = await api("post", `/inventory/${part.id}/consume`, A.warehouse.jwt).send({
      quantity: 2,
      sale: {
        unitSalePrice: 150,
        lineTotal: 300,
        partName: part.name,
        partNumber: part.partNumber,
        source: "direct",
      },
    });
    expect(sold.status).toBe(200);
    expect(sold.body.data.part.quantity).toBe(4);
    const sales = await api("get", "/inventory/sale-lines", A.warehouse.jwt);
    expect(sales.body.data.some((line) => line.inventoryPartId === part.id && line.quantity === 2)).toBe(true);
  });
});
