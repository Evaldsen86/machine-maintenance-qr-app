const request = require("supertest");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const RUN_DB_TESTS =
  process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

describeDb("Sessions, logout and roles (integration)", () => {
  let app, prisma;
  const password = `Aa${crypto.randomBytes(8).toString("hex")}9`;
  const nextPassword = `Bb${crypto.randomBytes(8).toString("hex")}8`;
  const companies = [];

  const api = (method, path, token) => {
    const req = request(app)[method](`/api/v1${path}`);
    return token ? req.set("Authorization", `Bearer ${token}`) : req;
  };

  const login = (companySlug, email, pass = password) =>
    api("post", "/auth/login").send({ companySlug, email, password: pass });

  const tenant = async (label) => {
    const suffix = crypto.randomBytes(4).toString("hex");
    const company = await prisma.company.create({ data: { name: `Auth ${label}`, slug: `auth-${label}-${suffix}` } });
    companies.push(company.id);
    const hash = await bcrypt.hash(password, 12);
    const mk = async (role, extra = {}) => {
      const label = role || "norole";
      const user = await prisma.user.create({
        data: { companyId: company.id, email: `${label}-${suffix}@example.test`, fullName: label, passwordHash: hash, ...extra },
      });
      if (role) {
        const created = await prisma.role.upsert({
          where: { companyId_code: { companyId: company.id, code: role } },
          update: {},
          create: { companyId: company.id, code: role, name: role, isSystem: true },
        });
        await prisma.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: created.id } });
      }
      return user;
    };
    return {
      company,
      admin: await mk("admin", { isCompanyAdmin: true }),
      tech: await mk("technician"),
      finance: await mk("finance"),
      none: await mk(null),
    };
  };

  beforeAll(async () => {
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    await prisma.$connect();
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { companyId: { in: companies } };
    for (const m of ["auditLog", "authRefreshToken", "authSession", "userRole", "role", "user"]) {
      await prisma[m].deleteMany({ where });
    }
    await prisma.company.deleteMany({ where: { id: { in: companies } } });
    await prisma.$disconnect();
  });

  test("login is company-aware and the same email in another company stays isolated", async () => {
    const a = await tenant("login-a");
    const b = await tenant("login-b");
    await prisma.user.update({ where: { id: b.admin.id }, data: { email: a.admin.email } });
    const ok = await login(a.company.slug, a.admin.email);
    expect(ok.status).toBe(200);
    expect(ok.body.user.companyId).toBe(a.company.id);
    expect((await login(b.company.slug, a.admin.email)).status).toBe(200);
    expect((await login("missing-company", a.admin.email)).status).toBe(401);
    expect((await api("get", "/machines", ok.body.token)).status).toBe(200);
    const other = await login(b.company.slug, a.admin.email);
    const machines = await api("get", "/machines", other.body.token);
    expect(machines.body.data.every((m) => m.companyId === b.company.id)).toBe(true);
  });

  test("refresh rotates the token and reuse revokes the session", async () => {
    const t = await tenant("refresh");
    const first = await login(t.company.slug, t.admin.email);
    expect(first.body.refreshToken).toBeTruthy();
    const rotated = await api("post", "/auth/refresh").send({ refreshToken: first.body.refreshToken });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(first.body.refreshToken);
    expect((await api("get", "/auth/me", rotated.body.token)).status).toBe(200);
    await prisma.authRefreshToken.updateMany({
      where: { sessionId: (await prisma.authSession.findFirst({ where: { userId: t.admin.id } })).id, usedAt: { not: null } },
      data: { usedAt: new Date(Date.now() - 60_000) },
    });
    const reuse = await api("post", "/auth/refresh").send({ refreshToken: first.body.refreshToken });
    expect(reuse.status).toBe(401);
    expect((await api("get", "/auth/me", rotated.body.token)).status).toBe(401);
  });

  test("logout invalidates the access token immediately", async () => {
    const t = await tenant("logout");
    const session = await login(t.company.slug, t.tech.email);
    expect((await api("post", "/auth/logout", session.body.token).send({})).status).toBe(200);
    expect((await api("get", "/auth/me", session.body.token)).status).toBe(401);
    expect((await api("post", "/auth/refresh").send({ refreshToken: session.body.refreshToken })).status).toBe(401);
  });

  test("logout revokes the session when the access token has expired", async () => {
    const t = await tenant("logout-expired");
    const session = await login(t.company.slug, t.tech.email);
    const stored = await prisma.authSession.findFirst({ where: { userId: t.tech.id, revokedAt: null } });
    const expired = jwt.sign(
      { sub: t.tech.id, companyId: t.company.id, sid: stored.id, isCompanyAdmin: false },
      process.env.JWT_SECRET,
      { expiresIn: -30, algorithm: "HS256" }
    );
    const logout = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${expired}`)
      .set("Cookie", `maskiina_refresh=${session.body.refreshToken}`)
      .send({});
    expect(logout.status).toBe(200);
    expect((await api("get", "/auth/me", session.body.token)).status).toBe(401);
    expect((await api("post", "/auth/refresh").send({ refreshToken: session.body.refreshToken })).status).toBe(401);
  });

  test("parallel refreshes with the same token keep the session", async () => {
    const t = await tenant("refresh-parallel");
    const first = await login(t.company.slug, t.admin.email);
    const [a, b] = await Promise.all([
      api("post", "/auth/refresh").send({ refreshToken: first.body.refreshToken }),
      api("post", "/auth/refresh").send({ refreshToken: first.body.refreshToken }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect((await api("get", "/auth/me", a.body.token)).status).toBe(200);
    expect((await api("get", "/auth/me", b.body.token)).status).toBe(200);
    const nextRefresh = a.body.refreshToken || b.body.refreshToken;
    expect(nextRefresh).toBeTruthy();
    expect((await api("post", "/auth/refresh").send({ refreshToken: nextRefresh })).status).toBe(200);
  });

  test("disabled users, password changes and role changes revoke access", async () => {
    const t = await tenant("revoke");
    const adminLogin = await login(t.company.slug, t.admin.email);
    const techLogin = await login(t.company.slug, t.tech.email);

    await api("patch", `/users/${t.tech.id}`, adminLogin.body.token).send({ status: "disabled" }).expect(200);
    expect((await api("get", "/machines", techLogin.body.token)).status).toBe(401);

    await api("patch", `/users/${t.tech.id}`, adminLogin.body.token).send({ status: "active" }).expect(200);
    const techAgain = await login(t.company.slug, t.tech.email);
    await api("post", `/users/${t.tech.id}/roles`, adminLogin.body.token).send({ roleCode: "finance" }).expect(200);
    expect((await api("get", "/auth/me", techAgain.body.token)).status).toBe(401);

    const adminAgain = await login(t.company.slug, t.admin.email);
    await api("post", "/auth/change-password", adminAgain.body.token)
      .send({ currentPassword: password, newPassword: nextPassword })
      .expect(200);
    expect((await api("get", "/auth/me", adminAgain.body.token)).status).toBe(401);
    expect((await login(t.company.slug, t.admin.email, nextPassword)).status).toBe(200);
  });

  test("admin reset forces a password change before internal data is readable", async () => {
    const t = await tenant("reset");
    const adminLogin = await login(t.company.slug, t.admin.email);
    const temp = `Cc${crypto.randomBytes(8).toString("hex")}7`;
    await api("post", `/users/${t.tech.id}/reset-password`, adminLogin.body.token).send({ temporaryPassword: temp }).expect(200);
    const techLogin = await login(t.company.slug, t.tech.email, temp);
    expect(techLogin.body.user.mustChangePassword).toBe(true);
    expect((await api("get", "/machines", techLogin.body.token)).status).toBe(403);
    expect((await api("get", "/auth/me", techLogin.body.token)).status).toBe(200);
    await api("post", "/auth/change-password", techLogin.body.token)
      .send({ currentPassword: temp, newPassword: nextPassword })
      .expect(200);
    const after = await login(t.company.slug, t.tech.email, nextPassword);
    expect(after.body.user.mustChangePassword).toBe(false);
    expect((await api("get", "/machines", after.body.token)).status).toBe(200);
  });

  test("users without a role cannot read internal data; finance can read but not manage", async () => {
    const t = await tenant("perms");
    const none = await login(t.company.slug, t.none.email);
    const finance = await login(t.company.slug, t.finance.email);
    const tech = await login(t.company.slug, t.tech.email);
    expect((await api("get", "/machines", none.body.token)).status).toBe(403);
    expect((await api("get", "/machines", finance.body.token)).status).toBe(200);
    expect((await api("post", "/machines", finance.body.token).send({ name: "X", model: "Y", serialNumber: "Z" })).status).toBe(403);
    expect((await api("get", "/users", finance.body.token)).status).toBe(200);
    expect((await api("post", "/users", finance.body.token).send({ email: "n@example.test", fullName: "Ny", password: password })).status).toBe(403);
    expect((await api("post", `/users/${t.none.id}/roles`, tech.body.token).send({ roleCode: "technician" })).status).toBe(403);
  });

  test("the last administrator cannot be disabled or stripped of the admin role", async () => {
    const t = await tenant("last-admin");
    const adminLogin = await login(t.company.slug, t.admin.email);
    expect((await api("patch", `/users/${t.admin.id}`, adminLogin.body.token).send({ status: "disabled" })).status).toBe(409);
    await api("delete", `/users/${t.admin.id}/roles/admin`, adminLogin.body.token).expect(200);
    const stillAdmin = await login(t.company.slug, t.admin.email);
    expect((await api("patch", `/users/${t.admin.id}`, stillAdmin.body.token).send({ isCompanyAdmin: false })).status).toBe(409);
  });

  test("concurrent administrator removals leave at least one administrator", async () => {
    const t = await tenant("last-admin-race");
    const hash = await bcrypt.hash(password, 12);
    const second = await prisma.user.create({
      data: {
        companyId: t.company.id,
        email: `admin2-${crypto.randomBytes(3).toString("hex")}@example.test`,
        fullName: "Second Admin",
        passwordHash: hash,
        isCompanyAdmin: true,
      },
    });
    const adminRole = await prisma.role.findFirst({ where: { companyId: t.company.id, code: "admin" } });
    await prisma.userRole.create({ data: { companyId: t.company.id, userId: second.id, roleId: adminRole.id } });
    const adminLogin = await login(t.company.slug, t.admin.email);
    const results = await Promise.all([
      api("patch", `/users/${t.admin.id}`, adminLogin.body.token).send({ status: "disabled" }),
      api("patch", `/users/${second.id}`, adminLogin.body.token).send({ status: "disabled" }),
    ]);
    const statuses = results.map((res) => res.status).sort();
    expect(statuses).toEqual([200, 409]);
    const remaining = await prisma.user.count({
      where: {
        companyId: t.company.id,
        deletedAt: null,
        status: "active",
        OR: [{ isCompanyAdmin: true }, { userRoles: { some: { role: { code: "admin", deletedAt: null } } } }],
      },
    });
    expect(remaining).toBe(1);
  });

  test("admin role assignment stays inside the company and is audited", async () => {
    const a = await tenant("roles-a");
    const b = await tenant("roles-b");
    const adminA = await login(a.company.slug, a.admin.email);
    expect((await api("post", `/users/${b.tech.id}/roles`, adminA.body.token).send({ roleCode: "leader" })).status).toBe(404);
    await api("post", `/users/${a.none.id}/roles`, adminA.body.token).send({ roleCode: "technician" }).expect(200);
    const logs = await prisma.auditLog.findMany({ where: { companyId: a.company.id } });
    expect(logs.some((l) => l.action === "login" && l.details?.success === true)).toBe(true);
    expect(logs.some((l) => l.action === "assign" && l.details?.roleCode === "technician")).toBe(true);
    const failed = await login(a.company.slug, a.admin.email, "wrong-password-value");
    expect(failed.status).toBe(401);
    const afterFail = await prisma.auditLog.findMany({ where: { companyId: a.company.id, action: "login" } });
    expect(afterFail.some((l) => l.details?.success === false)).toBe(true);
  });

  test("repeated failed logins are throttled", async () => {
    const t = await tenant("lock");
    const attempt = () => login(t.company.slug, t.admin.email, "wrong-password-value");
    for (let i = 0; i < 10; i++) expect((await attempt()).status).toBe(401);
    expect((await attempt()).status).toBe(429);
  });

  test("security headers are present on API responses", async () => {
    const res = await request(app).get("/api/v1/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
  });
});
