const request = require("supertest");
const crypto = require("crypto");
const QRCode = require("qrcode");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Public QR access (integration)", () => {
  let app, prisma, sign, A, B, token, qrId, imageId;
  const companies = [];
  const ALL = ["name", "category", "manufacturer", "model", "year", "serialNumber", "identificationNumbers", "specifications", "equipment", "images"];
  const profile = {
    isPublished: true,
    category: "Lastbil",
    year: 2021,
    identificationNumbers: { vin: "VIN-PUBLIC" },
    specifications: { power: "540 hk" },
    equipment: [{ type: "crane", manufacturer: "Hiab", model: "X-HiPro", specifications: { reach: "18 m" } }],
  };

  const api = (method, path, jwt) => {
    const r = request(app)[method](`/api/v1${path}`);
    return jwt ? r.set("Authorization", `Bearer ${jwt}`) : r;
  };
  const pub = (t = token) => api("get", `/public/qr/${t}`);
  const tokenOf = (res) => res.body.data.publicUrl.split("/q/")[1];

  const addUser = async (companyId, roleCode, extra = {}) => {
    const user = await prisma.user.create({
      data: { companyId, email: `${crypto.randomUUID()}@example.test`, fullName: "PRIVATE-EMPLOYEE", passwordHash: "x", ...extra },
    });
    if (roleCode) {
      const role = await prisma.role.create({ data: { companyId, code: roleCode, name: roleCode } });
      await prisma.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    }
    return { ...user, jwt: await sign(user) };
  };

  const tenant = async (label) => {
    const company = await prisma.company.create({ data: { name: `PRIVATE-CO-${label}`, slug: `pq-${crypto.randomUUID()}` } });
    companies.push(company.id);
    const companyId = company.id;
    const admin = await addUser(companyId, null, { isCompanyAdmin: true });
    const tech = await addUser(companyId, "technician");
    const mk = (n) =>
      prisma.machine.create({
        data: {
          companyId, name: `${label}-${n}`, brand: "Volvo", model: "FH16", serialNumber: `${label}-SN-${n}`,
          description: "PRIVATE-NOTE", locationName: "PRIVATE-LOC", locationAddress: "PRIVATE-ADDR",
          specifications: { price: "PRIVATE-PRICE", power: "PRIVATE-SPEC" }, metadata: { customer: "PRIVATE-CUST" },
        },
      });
    const machine = await mk(1);
    const other = await mk(2);
    await prisma.task.create({ data: { companyId, machineId: machine.id, title: "PRIVATE-TASK" } });
    await prisma.machineDocument.create({
      data: { companyId, machineId: machine.id, title: "PRIVATE-DOC", fileName: "d.pdf", filePath: "/d", accessLevel: "public" },
    });
    await prisma.serviceRecord.create({ data: { companyId, machineId: machine.id, serviceDate: new Date(), description: "PRIVATE-SERVICE" } });
    return { company, admin, tech, machine, other };
  };

  const publish = async (t, machine) => {
    await api("put", "/qr-codes/settings", t.admin.jwt).send({ enabled: true, publicFields: ALL }).expect(200);
    await api("put", `/qr-codes/machines/${machine.id}/profile`, t.admin.jwt).send(profile).expect(200);
    return api("post", "/qr-codes", t.admin.jwt).send({ machineId: machine.id }).expect(201);
  };

  beforeAll(async () => {
    process.env.PUBLIC_QR_RATE_LIMIT = "10000";
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    ({ issueTestAccessToken: sign } = require("./support/issueToken"));
    A = await tenant("A");
    B = await tenant("B");
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { companyId: { in: companies } };
    for (const m of ["auditLog", "authRefreshToken", "authSession", "machinePublicImage", "machinePublicProfile", "companyPublicQrSetting", "qRCode", "task", "machineDocument", "serviceRecord", "machine", "userRole", "permission", "role", "user"]) {
      await prisma[m].deleteMany({ where });
    }
    await prisma.company.deleteMany({ where: { id: { in: companies } } });
    await prisma.$disconnect();
  });

  test("nothing is public until company and machine are both approved", async () => {
    const res = await api("post", "/qr-codes", A.admin.jwt).send({ machineId: A.machine.id }).expect(201);
    qrId = res.body.data.id;
    token = tokenOf(res);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await pub().expect(404);
    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: true, publicFields: ALL }).expect(200);
    await pub().expect(404);
    await api("put", `/qr-codes/machines/${A.machine.id}/profile`, A.admin.jwt).send(profile).expect(200);
    await pub().expect(200);
  });

  test("public response contains only allowlisted data for the scanned machine", async () => {
    const png = (await QRCode.toBuffer("img")).toString("base64");
    const img = await api("post", `/qr-codes/machines/${A.machine.id}/images`, A.admin.jwt).send({ caption: "Side", dataBase64: png }).expect(201);
    imageId = img.body.data.id;
    const res = await pub().expect(200);
    expect(Object.keys(res.body.data).sort()).toEqual([...ALL].sort());
    const body = JSON.stringify(res.body);
    for (const leak of ["PRIVATE", A.machine.id, A.company.id, A.admin.id, "A-2", qrId]) expect(body).not.toContain(leak);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-robots-tag"]).toContain("noindex");
  });

  test("private keys written directly into stored JSON are still filtered", async () => {
    await prisma.machinePublicProfile.update({
      where: { machineId: A.machine.id },
      data: { specifications: { power: "540 hk", price: "PRIVATE" }, equipment: [{ type: "crane", notes: "PRIVATE" }] },
    });
    expect(JSON.stringify((await pub().expect(200)).body)).not.toContain("PRIVATE");
  });

  test("an admin token does not widen the public response", async () => {
    const anon = await pub();
    const authed = await api("get", `/public/qr/${token}?machineId=${A.other.id}&include=tasks`, A.admin.jwt);
    expect(authed.body).toEqual(anon.body);
  });

  test("company field selection is enforced and isolated per company", async () => {
    const bToken = tokenOf(await publish(B, B.machine));
    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: true, publicFields: ["name", "model"] }).expect(200);
    expect((await pub()).body.data).toEqual({ name: "A-1", model: "FH16" });
    await api("get", `/public/qr/${token}/images/${imageId}`).expect(404);
    expect((await pub(bToken)).body.data.serialNumber).toBe("B-SN-1");
    await api("get", `/public/qr/${bToken}/images/${imageId}`).expect(404);
    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: true, publicFields: ["description"] }).expect(400);
    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: false, publicFields: ALL }).expect(200);
    await pub().expect(404);
    await api("put", "/qr-codes/settings", A.admin.jwt).send({ enabled: true, publicFields: ALL }).expect(200);
  });

  test("approved images are served safely", async () => {
    const res = await api("get", `/public/qr/${token}/images/${imageId}`).expect(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    const svg = Buffer.from("<svg onload='alert(1)'></svg>").toString("base64");
    await api("post", `/qr-codes/machines/${A.machine.id}/images`, A.admin.jwt).send({ dataBase64: svg }).expect(400);
  });

  test("modified or guessed identifiers all return the same 404", async () => {
    const legacy = crypto.randomBytes(32).toString("base64url");
    await prisma.qRCode.create({ data: { companyId: A.company.id, machineId: A.machine.id, qrToken: legacy, publicSlug: "a-1-slug" } });
    const flipped = (token[0] === "A" ? "B" : "A") + token.slice(1);
    for (const t of [flipped, legacy, "a-1-slug", A.machine.id, qrId, "A-SN-1", "%27%20OR%201%3D1"]) {
      const res = await pub(t).expect(404);
      expect(res.body).toEqual({ success: false, message: "Not found" });
    }
    for (const m of ["post", "put", "patch", "delete"]) await api(m, `/public/qr/${token}`).send({}).expect(404);
    await api("get", "/public/qr").expect(404);
    await api("get", `/public/qr/${token}/images/not-a-uuid`).expect(404);
  });

  test("every protected route rejects anonymous callers and public tokens", async () => {
    const id = A.machine.id;
    const routes = [
      ["get", "/auth/me"], ["get", "/companies/me"], ["post", "/companies"], ["get", "/users"], ["post", "/users"],
      ["patch", `/users/${id}`], ["get", "/roles"], ["post", "/roles"], ["get", "/machines"], ["get", `/machines/${id}`],
      ["post", "/machines"], ["patch", `/machines/${id}`], ["delete", `/machines/${id}`], ["get", `/machines/${id}/time-entries`],
      ["get", "/qr-codes"], ["post", "/qr-codes"], ["get", `/qr-codes/${qrId}`], ["post", "/qr-codes/validate"],
      ["get", "/qr-codes/settings"], ["put", "/qr-codes/settings"], ["post", `/qr-codes/${qrId}/revoke`],
      ["post", `/qr-codes/${qrId}/rotate`], ["get", `/qr-codes/machines/${id}/profile`], ["put", `/qr-codes/machines/${id}/profile`],
      ["post", `/qr-codes/machines/${id}/images`], ["get", `/qr-codes/machines/${id}/images/${imageId}`],
      ["delete", `/qr-codes/machines/${id}/images/${imageId}`], ["get", "/time-entries/active"], ["get", "/time-entries/queue"],
      ["post", "/time-entries/start"], ["get", `/time-entries/${id}`], ["get", `/tasks/${id}/time-entries`],
      ["get", "/notification-settings"], ["get", "/email-outbox"], ["post", "/internal/jobs/process-email-outbox"],
    ];
    for (const [m, p] of routes) {
      expect([m, p, (await api(m, p)).status]).toEqual([m, p, 401]);
      expect([m, p, (await api(m, p, token)).status]).toEqual([m, p, 401]);
    }
  });

  test("slug, hash and client-chosen tokens are rejected", async () => {
    await api("post", "/qr-codes/validate", A.admin.jwt).send({ publicSlug: "a-1-slug" }).expect(400);
    await api("post", "/qr-codes/validate", A.admin.jwt).send({ payloadHash: "x" }).expect(400);
    await api("post", "/qr-codes", A.admin.jwt).send({ machineId: A.machine.id, qrToken: "12345678" }).expect(400);
  });

  test("internal access follows real permissions", async () => {
    const res = await api("post", "/qr-codes/validate", A.tech.jwt).send({ qrToken: token }).expect(200);
    expect(res.body.data.machineId).toBe(A.machine.id);
    expect(JSON.stringify(res.body)).not.toContain(token);
    await api("get", "/qr-codes", A.tech.jwt).expect(403);
    await api("post", `/qr-codes/${qrId}/revoke`, A.tech.jwt).expect(403);
    await api("put", "/qr-codes/settings", A.tech.jwt).send({ enabled: false, publicFields: [] }).expect(403);
    expect((await api("get", "/users", A.tech.jwt)).body.data[0]).not.toHaveProperty("email");

    const outsider = await addUser(A.company.id, "customer");
    await api("post", "/qr-codes/validate", outsider.jwt).send({ qrToken: token }).expect(403);
    await api("get", `/machines/${A.machine.id}`, outsider.jwt).expect(403);

    const role = await prisma.role.findFirst({ where: { companyId: A.company.id, code: "customer" } });
    const perm = await prisma.permission.create({ data: { companyId: A.company.id, code: "public_qr:manage", name: "QR" } });
    await prisma.userRole.create({ data: { companyId: A.company.id, userId: outsider.id, roleId: role.id, permissionId: perm.id } });
    await api("get", "/qr-codes", outsider.jwt).expect(200);
    expect((await api("get", "/auth/me", outsider.jwt)).body.user.capabilities.managePublicQr).toBe(true);
  });

  test("other companies cannot reach or manage the code", async () => {
    const j = B.admin.jwt;
    await api("post", "/qr-codes/validate", j).send({ qrToken: token }).expect(404);
    await api("post", `/qr-codes/${qrId}/revoke`, j).expect(404);
    await api("post", `/qr-codes/${qrId}/rotate`, j).expect(404);
    await api("get", `/qr-codes/machines/${A.machine.id}/profile`, j).expect(404);
    await api("put", `/qr-codes/machines/${A.machine.id}/profile`, j).send(profile).expect(404);
    await api("delete", `/qr-codes/machines/${A.machine.id}/images/${imageId}`, j).expect(404);
    const forged = crypto.randomBytes(32).toString("base64url");
    await prisma.qRCode.create({ data: { companyId: B.company.id, machineId: A.machine.id, qrToken: forged, publicToken: forged } });
    await pub(forged).expect(404);
  });

  test("suspended companies, expired codes and unpublished machines are hidden", async () => {
    await prisma.company.update({ where: { id: A.company.id }, data: { status: "suspended" } });
    await pub().expect(404);
    await api("get", "/auth/me", A.admin.jwt).expect(401);
    await prisma.company.update({ where: { id: A.company.id }, data: { status: "active" } });
    await prisma.qRCode.update({ where: { id: qrId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await pub().expect(404);
    await api("post", `/qr-codes/${qrId}/rotate`, A.admin.jwt).expect(409);
    await prisma.qRCode.update({ where: { id: qrId }, data: { expiresAt: null } });
    await api("put", `/qr-codes/machines/${A.machine.id}/profile`, A.admin.jwt).send({ ...profile, isPublished: false }).expect(200);
    await pub().expect(404);
    await api("put", `/qr-codes/machines/${A.machine.id}/profile`, A.admin.jwt).send(profile).expect(200);
  });

  test("rotation, revocation and machine deletion end access and are audited", async () => {
    const rotated = await api("post", `/qr-codes/${qrId}/rotate`, A.admin.jwt).expect(201);
    await pub().expect(404);
    await api("get", `/public/qr/${token}/images/${imageId}`).expect(404);
    const next = tokenOf(rotated);
    await pub(next).expect(200);
    await api("post", `/qr-codes/${rotated.body.data.id}/revoke`, A.admin.jwt).expect(200);
    await pub(next).expect(404);
    await api("post", "/qr-codes/validate", A.tech.jwt).send({ qrToken: next }).expect(404);
    const third = tokenOf(await publish(A, A.other));
    await api("delete", `/machines/${A.other.id}`, A.admin.jwt).expect(204);
    await pub(third).expect(404);
    const logs = await prisma.auditLog.findMany({ where: { companyId: A.company.id, entityType: "qr_code" } });
    expect(logs.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  test("rotation keeps the expiry of a time-limited code", async () => {
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    const created = await api("post", "/qr-codes", A.admin.jwt).send({ machineId: A.machine.id, expiresAt }).expect(201);
    const rotated = await api("post", `/qr-codes/${created.body.data.id}/rotate`, A.admin.jwt).expect(201);
    expect(rotated.body.data.expiresAt).toBe(expiresAt);
    await pub(tokenOf(rotated)).expect(200);
    await api("post", `/qr-codes/${rotated.body.data.id}/revoke`, A.admin.jwt).expect(200);
  });

  test("repeated failed logins are throttled", async () => {
    const attempt = () => api("post", "/auth/login").send({ companySlug: "default-company", email: "nobody@example.test", password: "wrong-password" });
    for (let i = 0; i < 10; i++) await attempt().expect(401);
    await attempt().expect(429);
  });
});
