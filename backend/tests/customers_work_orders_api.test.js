const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Customers, work orders and tasks API (integration)", () => {
  let app;
  let prisma;
  let sign;
  let A;
  let B;
  const companies = [];

  const api = (method, path, token) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`);

  const addUser = async (companyId, roleCode, extra = {}) => {
    const user = await prisma.user.create({
      data: { companyId, email: `${crypto.randomUUID()}@example.test`, fullName: "Test User", passwordHash: "x", ...extra },
    });
    if (roleCode) {
      const role = await prisma.role.create({ data: { companyId, code: roleCode, name: roleCode } });
      await prisma.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    }
    return { ...user, jwt: await sign(user) };
  };

  const tenant = async (label) => {
    const company = await prisma.company.create({ data: { name: `Workshop ${label}`, slug: `ws-${crypto.randomUUID()}` } });
    companies.push(company.id);
    const admin = await addUser(company.id, null, { isCompanyAdmin: true, fullName: `Admin ${label}` });
    const leader = await addUser(company.id, "leader", { fullName: `Leader ${label}` });
    const tech = await addUser(company.id, "technician", { fullName: `Tech ${label}` });
    const machine = await prisma.machine.create({
      data: { companyId: company.id, name: `Machine ${label}`, model: "M", serialNumber: `SN-${crypto.randomUUID()}` },
    });
    return { company, admin, leader, tech, machine };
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
        "taskAssignee",
        "task",
        "workOrder",
        "project",
        "numberSequence",
        "offer",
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

  test("leader can create, edit and reload a customer", async () => {
    const created = await api("post", "/customers", A.leader.jwt).send({
      name: "Fiktiv Havn ApS",
      email: "ordre@fiktiv-havn.test",
      registrationNo: "DK12345678",
      addressLine1: "Kajgade 1",
      city: "Nuuk",
      postalCode: "3900",
      country: "GL",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.companyId).toBe(A.company.id);
    const patched = await api("patch", `/customers/${created.body.data.id}`, A.leader.jwt).send({ phone: "123456" });
    expect(patched.status).toBe(200);
    const loaded = await api("get", `/customers/${created.body.data.id}`, A.admin.jwt);
    expect(loaded.status).toBe(200);
    expect(loaded.body.data.phone).toBe("123456");
    expect(loaded.body.data.city).toBe("Nuuk");
  });

  test("billable work order requires a customer, unique number and completion timestamp", async () => {
    const customer = await api("post", "/customers", A.leader.jwt).send({ name: "Fiktiv Vaerksted Kunde" });
    expect(customer.status).toBe(201);

    const missingCustomer = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Billable without customer",
      billingMode: "time_and_material",
    });
    expect(missingCustomer.status).toBe(400);

    const created = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Kran service",
      number: "WO-P15-1",
      customerId: customer.body.data.id,
      machineId: A.machine.id,
      billingMode: "time_and_material",
      responsibleUserId: A.leader.id,
    });
    expect(created.status).toBe(201);
    expect(created.body.data.number).toBe("WO-P15-1");
    expect(created.body.data.customerId).toBe(customer.body.data.id);
    expect(created.body.data.responsibleUserId).toBe(A.leader.id);
    expect(created.body.data.completedAt).toBeNull();

    const duplicate = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Duplicate",
      number: "WO-P15-1",
      customerId: customer.body.data.id,
      billingMode: "fixed_price",
    });
    expect(duplicate.status).toBe(409);

    const completed = await api("patch", `/work-orders/${created.body.data.id}`, A.leader.jwt).send({ status: "completed" });
    expect(completed.status).toBe(200);
    expect(completed.body.data.status).toBe("completed");
    expect(completed.body.data.completedAt).toBeTruthy();
  });

  test("project and task persist and survive reload", async () => {
    const customer = await api("post", "/customers", A.leader.jwt).send({ name: "Fiktiv Projektkunde" });
    const project = await api("post", "/projects", A.leader.jwt).send({
      name: "Havnekran 2026",
      customerId: customer.body.data.id,
      managerUserId: A.leader.id,
    });
    expect(project.status).toBe(201);
    expect(project.body.data.number).toMatch(/^P-/);
    expect(project.body.data.managerUserId).toBe(A.leader.id);

    const workOrder = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Projektordre",
      projectId: project.body.data.id,
      machineId: A.machine.id,
      billingMode: "time_and_material",
    });
    expect(workOrder.status).toBe(201);
    expect(workOrder.body.data.customerId).toBe(customer.body.data.id);

    const task = await api("post", "/tasks", A.tech.jwt).send({
      machineId: A.machine.id,
      workOrderId: workOrder.body.data.id,
      title: "Skift wire",
      description: "Fiktiv opgave",
      status: "ready-for-repair",
      customerName: "Fiktiv Projektkunde",
      equipmentType: "crane",
    });
    expect(task.status).toBe(201);
    expect(task.body.data.workOrderId).toBe(workOrder.body.data.id);

    const edited = await api("patch", `/tasks/${task.body.data.id}`, A.tech.jwt).send({
      status: "in-progress",
      customerName: "Fiktiv Projektkunde",
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data.status).toBe("in-progress");

    const machine = await api("get", `/machines/${A.machine.id}`, A.admin.jwt);
    expect(machine.body.data.tasks.some((row) => row.id === task.body.data.id && row.title === "Skift wire")).toBe(true);

    const reloaded = await api("get", `/tasks/${task.body.data.id}`, A.leader.jwt);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.data.status).toBe("in-progress");
    expect(reloaded.body.data.customerName).toBe("Fiktiv Projektkunde");
  });

  test("another company cannot read or change workshop records", async () => {
    const customer = await api("post", "/customers", B.leader.jwt).send({ name: "Company B customer" });
    const project = await api("post", "/projects", B.leader.jwt).send({
      name: "B project",
      customerId: customer.body.data.id,
    });
    const workOrder = await api("post", "/work-orders", B.leader.jwt).send({
      title: "B order",
      customerId: customer.body.data.id,
      machineId: B.machine.id,
      number: "WO-B-1",
    });
    const task = await api("post", "/tasks", B.leader.jwt).send({
      machineId: B.machine.id,
      title: "B task",
    });

    expect((await api("get", `/customers/${customer.body.data.id}`, A.admin.jwt)).status).toBe(404);
    expect((await api("patch", `/customers/${customer.body.data.id}`, A.admin.jwt).send({ name: "Hacked" })).status).toBe(404);
    expect((await api("get", `/projects/${project.body.data.id}`, A.admin.jwt)).status).toBe(404);
    expect((await api("patch", `/projects/${project.body.data.id}`, A.admin.jwt).send({ name: "Hacked" })).status).toBe(404);
    expect((await api("get", `/work-orders/${workOrder.body.data.id}`, A.admin.jwt)).status).toBe(404);
    expect((await api("patch", `/work-orders/${workOrder.body.data.id}`, A.admin.jwt).send({ title: "Hacked" })).status).toBe(404);
    expect((await api("get", `/tasks/${task.body.data.id}`, A.admin.jwt)).status).toBe(404);
    expect((await api("patch", `/tasks/${task.body.data.id}`, A.admin.jwt).send({ title: "Hacked" })).status).toBe(404);
    expect((await api("post", "/work-orders", A.leader.jwt).send({
      title: "Cross tenant",
      customerId: customer.body.data.id,
      billingMode: "time_and_material",
    })).status).toBe(404);

    const listed = await api("get", "/customers", A.admin.jwt);
    expect(listed.body.data.map((row) => row.id)).not.toContain(customer.body.data.id);
    expect((await prisma.customer.findUnique({ where: { id: customer.body.data.id } })).name).toBe("Company B customer");
  });

  test("clearing task assignees survives a reload", async () => {
    const created = await api("post", "/tasks", A.leader.jwt).send({
      machineId: A.machine.id,
      title: "Tildel og ryd",
      assignedTo: A.tech.id,
      assignedToIds: [A.tech.id],
    });
    expect(created.status).toBe(201);
    expect(created.body.data.assignedTo).toBe(A.tech.id);

    const cleared = await api("patch", `/tasks/${created.body.data.id}`, A.leader.jwt).send({
      assignedTo: null,
      assignedToIds: [],
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.assignedTo).toBeUndefined();
    expect(cleared.body.data.assignedToIds || []).toEqual([]);

    const reloaded = await api("get", `/tasks/${created.body.data.id}`, A.admin.jwt);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.data.assignedTo).toBeUndefined();
    expect(reloaded.body.data.assignedToIds || []).toEqual([]);
    expect(await prisma.taskAssignee.count({ where: { taskId: created.body.data.id } })).toBe(0);
  });

  test("changed task customer name survives a reload", async () => {
    const original = await api("post", "/customers", A.leader.jwt).send({ name: "Fiktiv Havn 811" });
    expect(original.status).toBe(201);
    const created = await api("post", "/tasks", A.leader.jwt).send({
      machineId: A.machine.id,
      title: "Kundenavn redigeres",
      customerId: original.body.data.id,
      customerName: "Fiktiv Havn 811",
    });
    expect(created.status).toBe(201);
    expect(created.body.data.customerId).toBe(original.body.data.id);

    const renamed = await api("patch", `/tasks/${created.body.data.id}`, A.leader.jwt).send({
      customerId: original.body.data.id,
      customerName: "Fiktiv Havn Edited 811",
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.customerName).toBe("Fiktiv Havn Edited 811");
    expect(renamed.body.data.customerId).not.toBe(original.body.data.id);

    const reloaded = await api("get", `/tasks/${created.body.data.id}`, A.admin.jwt);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.data.customerName).toBe("Fiktiv Havn Edited 811");
    expect(reloaded.body.data.customerId).toBe(renamed.body.data.customerId);

    const matching = await api("patch", `/tasks/${created.body.data.id}`, A.leader.jwt).send({
      customerId: null,
      customerName: "Fiktiv Havn 811",
    });
    expect(matching.status).toBe(200);
    expect(matching.body.data.customerName).toBe("Fiktiv Havn 811");
    expect(matching.body.data.customerId).toBe(original.body.data.id);
  });

  test("task work order link rejects a different machine", async () => {
    const otherMachine = await prisma.machine.create({
      data: {
        companyId: A.company.id,
        name: "Machine A2",
        model: "M",
        serialNumber: `SN-${crypto.randomUUID()}`,
      },
    });
    const customer = await api("post", "/customers", A.leader.jwt).send({ name: "Fiktiv Maskinkunde" });
    const workOrder = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Ordre paa maskine A",
      customerId: customer.body.data.id,
      machineId: A.machine.id,
      billingMode: "time_and_material",
    });
    expect(workOrder.status).toBe(201);

    const mismatchedCreate = await api("post", "/tasks", A.tech.jwt).send({
      machineId: otherMachine.id,
      workOrderId: workOrder.body.data.id,
      title: "Forkert maskine",
    });
    expect(mismatchedCreate.status).toBe(400);

    const task = await api("post", "/tasks", A.tech.jwt).send({
      machineId: otherMachine.id,
      title: "Opgave paa maskine A2",
    });
    expect(task.status).toBe(201);

    const mismatchedLink = await api("patch", `/tasks/${task.body.data.id}`, A.tech.jwt).send({
      workOrderId: workOrder.body.data.id,
    });
    expect(mismatchedLink.status).toBe(400);

    const linked = await api("post", "/tasks", A.tech.jwt).send({
      machineId: A.machine.id,
      workOrderId: workOrder.body.data.id,
      title: "Opgave paa maskine A",
    });
    expect(linked.status).toBe(201);

    const mismatchedMachine = await api("patch", `/tasks/${linked.body.data.id}`, A.tech.jwt).send({
      machineId: otherMachine.id,
    });
    expect(mismatchedMachine.status).toBe(400);

    const reloaded = await api("get", `/tasks/${linked.body.data.id}`, A.leader.jwt);
    expect(reloaded.body.data.machineId).toBe(A.machine.id);
    expect(reloaded.body.data.workOrderId).toBe(workOrder.body.data.id);
  });

  test("automatic numbers skip manual project and work order numbers", async () => {
    const C = await tenant("C");
    const customer = await api("post", "/customers", C.leader.jwt).send({ name: "Fiktiv Nummerkunde" });
    const manualProject = await api("post", "/projects", C.leader.jwt).send({
      name: "Manuelt projektnummer",
      customerId: customer.body.data.id,
      number: "P-0001",
    });
    expect(manualProject.status).toBe(201);
    expect(manualProject.body.data.number).toBe("P-0001");

    const autoProject = await api("post", "/projects", C.leader.jwt).send({
      name: "Automatisk projektnummer",
      customerId: customer.body.data.id,
    });
    expect(autoProject.status).toBe(201);
    expect(autoProject.body.data.number).toMatch(/^P-/);
    expect(autoProject.body.data.number).not.toBe("P-0001");

    const manualOrder = await api("post", "/work-orders", C.leader.jwt).send({
      title: "Manuel arbejdsordre",
      customerId: customer.body.data.id,
      number: "WO-0001",
      billingMode: "time_and_material",
    });
    expect(manualOrder.status).toBe(201);
    expect(manualOrder.body.data.number).toBe("WO-0001");

    const autoOrder = await api("post", "/work-orders", C.leader.jwt).send({
      title: "Automatisk arbejdsordre",
      customerId: customer.body.data.id,
      billingMode: "time_and_material",
    });
    expect(autoOrder.status).toBe(201);
    expect(autoOrder.body.data.number).toMatch(/^WO-/);
    expect(autoOrder.body.data.number).not.toBe("WO-0001");
  });

  test("non-billable work order may omit a customer", async () => {
    const created = await api("post", "/work-orders", A.leader.jwt).send({
      title: "Intern ordre",
      billingMode: "non_billable",
      machineId: A.machine.id,
    });
    expect(created.status).toBe(201);
    expect(created.body.data.customerId).toBeNull();
    expect(created.body.data.number).toMatch(/^WO-/);
  });
});
