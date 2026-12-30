const request = require("supertest");
const crypto = require("crypto");

const RUN_DB_TESTS = process.env.RUN_PHASE6A_DB_TESTS === "true" && Boolean(process.env.DATABASE_URL) && Boolean(process.env.JWT_SECRET);
const describeDb = RUN_DB_TESTS ? describe : describe.skip;

const H = 3600 * 1000;
const ago = (h) => new Date(Date.now() - h * H);
const later = (h) => new Date(Date.now() + h * H);
const TIMER = "workshop.timer_running";
const APPROVAL = "workshop.approval_pending";

describeDb("Jobs and automation (integration)", () => {
  let app, prisma, queue, engine, dispatcher, outbox, createWorker, handlers;
  let T;
  let sent;
  const companies = [];

  const api = (method, path, user) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${user.token}`);

  const tenant = async () => {
    const { issueTestAccessToken } = require("./support/issueToken");
    const sfx = crypto.randomBytes(5).toString("hex");
    const company = await prisma.company.create({ data: { name: `Auto ${sfx}`, slug: `auto-${sfx}` } });
    companies.push(company.id);
    const companyId = company.id;
    const mk = async (role) => {
      const r = await prisma.role.create({ data: { companyId, code: role, name: role } });
      const u = await prisma.user.create({ data: { companyId, email: `${role}-${sfx}@example.test`, fullName: `${role} ${sfx}`, passwordHash: "x", isCompanyAdmin: role === "admin" } });
      await prisma.userRole.create({ data: { companyId, userId: u.id, roleId: r.id } });
      return { ...u, token: await issueTestAccessToken(u) };
    };
    const created = { companyId, admin: await mk("admin"), leader: await mk("leader"), tech: await mk("technician") };
    await prisma.rateCard.create({
      data: {
        companyId,
        kind: "cost",
        userId: created.tech.id,
        hourlyRate: 200,
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await prisma.rateCard.create({
      data: {
        companyId,
        kind: "cost",
        userId: created.leader.id,
        hourlyRate: 200,
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    return created;
  };
  const timer = (t, h = 11, extra = {}) => prisma.timeEntry.create({ data: { companyId: t.companyId, userId: t.tech.id, startTime: ago(h), status: "active", approvalStatus: extra.endTime ? "draft" : "running", ...extra } });
  const submitted = (t, h = 50, extra = {}) =>
    prisma.timeEntry.create({ data: { companyId: t.companyId, userId: t.tech.id, startTime: ago(h + 2), endTime: ago(h + 1), durationMinutes: 60, status: extra.status || "submitted", approvalStatus: extra.status === "approved" ? "approved" : "submitted", payrollStatus: extra.status === "approved" ? "eligible" : "not_eligible", submittedAt: ago(h), ...extra } });
  const enable = async (t, ruleType, extra = {}) => {
    const res = await api("post", "/automation/rules", t.admin).send({ ruleType, enabled: true, timezone: "Europe/Copenhagen", ...extra });
    expect(res.status).toBe(201);
    return res.body.data;
  };
  const worker = (t, opts = {}) => createWorker({ companyIds: [t.companyId], ...opts });
  // Runs evaluations but leaves their email in the outbox.
  const evalOnly = (t) => ({
    drain: async () => {
      const companyIds = [t.companyId];
      await queue.fireDueSchedules({ companyIds });
      for (let j = await queue.claimJob({ workerId: "t", companyIds }); j; j = await queue.claimJob({ workerId: "t", companyIds })) await worker(t).execute(j);
    },
  });
  const rerun = async (t, rule, w = worker(t)) => {
    expect((await api("post", `/automation/rules/${rule.id}/run`, t.admin)).status).toBe(202);
    await w.drain();
  };
  const count = (model, t, where = {}) => prisma[model].count({ where: { companyId: t.companyId, ...where } });
  const job = (t, extra = {}) => queue.enqueueJob({ companyId: t.companyId, type: "test", idempotencyKey: crypto.randomUUID(), ...extra });
  const getJob = (id) => prisma.job.findUnique({ where: { id }, include: { history: { orderBy: { attempt: "asc" } } } });
  const mail = (t, extra = {}) =>
    outbox.enqueueEmail({ companyId: t.companyId, notificationType: "test", entityType: "x", recipientEmail: t.tech.email, recipientUserId: t.tech.id, subject: "s", bodyText: "b", idempotencyKey: crypto.randomUUID(), ...extra });
  const getMail = (id) => prisma.emailOutbox.findUnique({ where: { id } });

  beforeAll(() => {
    process.env.EMAIL_ENABLED = "false";
    process.env.EMAIL_PROVIDER = "console";
    process.env.EMAIL_PROCESS_ON_ENQUEUE = "false";
    ({ app } = require("../src/app"));
    ({ prisma } = require("../src/lib/prisma"));
    queue = require("../src/jobs/queue");
    engine = require("../src/automation/engine");
    dispatcher = require("../src/email/emailDispatcher");
    outbox = require("../src/email/emailOutboxService");
    ({ createWorker, handlers } = require("../src/jobs/worker"));
  });
  beforeEach(async () => {
    T = await tenant();
    sent = [];
    dispatcher.setEmailProviderForTests({ name: "mock", send: async (m) => (sent.push(m), { messageId: "m", previewOnly: true }) });
  });
  afterAll(async () => {
    dispatcher.setEmailProviderForTests(null);
    const where = { companyId: { in: companies } };
    for (const m of ["automationDelivery", "automationExecution", "automationRule", "notification", "jobAttempt", "job", "jobSchedule"]) {
      await prisma[m].deleteMany({ where });
    }
    await prisma.workerHeartbeat.deleteMany({});
    for (const m of ["auditLog", "authRefreshToken", "authSession", "emailOutbox", "companyNotificationSetting", "timeEntry", "rateCard", "userRole", "role", "user"]) await prisma[m].deleteMany({ where });
    await prisma.company.deleteMany({ where: { id: { in: companies } } });
    await prisma.$disconnect();
  });

  describe("queue", () => {
    test("enqueue is idempotent per company, also inside a transaction", async () => {
      const other = await tenant();
      const results = await prisma.$transaction(async (tx) => [
        await queue.enqueueJob({ companyId: T.companyId, type: "test", idempotencyKey: "k" }, tx),
        await queue.enqueueJob({ companyId: T.companyId, type: "test", idempotencyKey: "k" }, tx),
      ]);
      expect(results[0]).toBeTruthy();
      expect(results[1]).toBeNull();
      expect(await job(other, { idempotencyKey: "k" })).toBeTruthy();
    });

    test("concurrent workers run each job once", async () => {
      for (let i = 0; i < 12; i += 1) await job(T);
      const seen = [];
      const h = { ...handlers, test: async (j) => (seen.push(j.id), {}) };
      await Promise.all([1, 2, 3].map(() => worker(T, { handlers: h }).drain()));
      await worker(T, { handlers: h }).drain();
      expect(seen).toHaveLength(12);
      expect(new Set(seen).size).toBe(12);
    });

    test("per-company concurrency cap holds", async () => {
      for (let i = 0; i < 5; i += 1) await job(T);
      const claimed = await Promise.all([1, 2, 3, 4].map((i) => queue.claimJob({ workerId: `w${i}`, perCompanyLimit: 2, companyIds: [T.companyId] })));
      await queue.claimJob({ workerId: "w5", perCompanyLimit: 2, companyIds: [T.companyId] });
      await queue.claimJob({ workerId: "w6", perCompanyLimit: 2, companyIds: [T.companyId] });
      expect(claimed.filter(Boolean).length).toBeLessThanOrEqual(2);
      expect(await count("job", T, { status: "running" })).toBe(2);
    });

    test("transient errors back off, then succeed with history", async () => {
      const j = await job(T);
      let calls = 0;
      const h = { ...handlers, test: async () => { if (++calls === 1) throw new Error("boom"); return { ok: true }; } };
      await worker(T, { handlers: h }).drain();
      let row = await getJob(j.id);
      expect(row).toMatchObject({ status: "failed", attempts: 1, lastError: "boom" });
      expect(row.runAt.getTime()).toBeGreaterThan(Date.now() + 20000);
      await worker(T, { handlers: h, clock: () => later(0.1) }).drain();
      row = await getJob(j.id);
      expect(row).toMatchObject({ status: "succeeded", attempts: 2, result: { ok: true } });
      expect(row.history.map((a) => a.status)).toEqual(["failed", "succeeded"]);
    });

    test("exhausted and permanent failures become dead and are audited", async () => {
      const a = await job(T, { maxAttempts: 2 });
      const b = await job(T, { type: "unknown" });
      const h = { ...handlers, test: async () => { throw new Error("always"); } };
      await worker(T, { handlers: h }).drain();
      await worker(T, { handlers: h, clock: () => later(2) }).drain();
      expect(await getJob(a.id)).toMatchObject({ status: "dead", attempts: 2 });
      expect(await getJob(b.id)).toMatchObject({ status: "dead", attempts: 1 });
      const jobAudits = await prisma.auditLog.findMany({ where: { companyId: T.companyId, entityType: "job" } });
      expect(jobAudits.filter((row) => row.details?.status === "dead")).toHaveLength(2);
    });

    test("expired lease is recovered and the stale worker is fenced off", async () => {
      const j = await job(T);
      const opts = { companyIds: [T.companyId], leaseMs: 1000 };
      const stale = await queue.claimJob({ ...opts, workerId: "crashed" });
      const t1 = new Date(Date.now() + 5000);
      expect(await queue.recoverExpiredJobs({ now: t1, companyIds: [T.companyId] })).toBe(1);
      const fresh = await queue.claimJob({ ...opts, workerId: "new", now: later(1) });
      expect(fresh.id).toBe(j.id);
      expect(await queue.completeJob(stale, {})).toBe(false);
      await expect(prisma.$transaction((tx) => queue.assertLease(tx, stale))).rejects.toThrow("lease lost");
      expect(await queue.completeJob(fresh, {})).toBe(true);
      expect((await getJob(j.id)).history.map((a) => a.status)).toEqual(["lease_expired", "succeeded"]);
    });

    test("a job that keeps crashing dies; released jobs keep their attempt", async () => {
      const j = await job(T, { maxAttempts: 1 });
      const opts = { companyIds: [T.companyId], workerId: "w", leaseMs: 1000 };
      await queue.releaseJob(await queue.claimJob(opts));
      expect((await getJob(j.id)).attempts).toBe(0);
      await queue.claimJob(opts);
      await queue.recoverExpiredJobs({ now: later(1), companyIds: [T.companyId] });
      expect((await getJob(j.id)).status).toBe("dead");
    });

    test("a schedule fires once per slot across workers; suspended companies wait", async () => {
      await prisma.jobSchedule.create({ data: { companyId: T.companyId, key: "s", type: "test", intervalSeconds: 3600, nextRunAt: ago(5) } });
      const fire = () => queue.fireDueSchedules({ companyIds: [T.companyId] });
      await prisma.company.update({ where: { id: T.companyId }, data: { status: "suspended" } });
      expect(await fire()).toBe(0);
      await prisma.company.update({ where: { id: T.companyId }, data: { status: "active" } });
      const fired = await Promise.all([fire(), fire(), fire()]);
      expect(fired.reduce((a, b) => a + b)).toBe(1);
      expect(await count("job", T)).toBe(1);
    });

    test("the running loop processes jobs and stops cleanly", async () => {
      const j = await job(T);
      const w = worker(T, { pollMs: 50, handlers: { ...handlers, test: async () => ({}) } });
      const done = w.loop();
      for (let i = 0; i < 100 && (await getJob(j.id)).status !== "succeeded"; i += 1) await new Promise((r) => setTimeout(r, 50));
      await w.stop();
      await done;
      expect((await getJob(j.id)).status).toBe("succeeded");
    });
  });

  describe("outbox", () => {
    test("exhausted failures do not starve new mail", async () => {
      await prisma.emailOutbox.createMany({
        data: Array.from({ length: 80 }, () => ({ companyId: T.companyId, notificationType: "t", entityType: "x", recipientEmail: "a@b.c", subject: "s", bodyText: "b", status: "failed", attemptCount: 3, maxAttempts: 3, scheduledAt: ago(10), idempotencyKey: crypto.randomUUID() })),
      });
      const m = await mail(T);
      expect((await dispatcher.processEmailOutbox(20, { companyId: T.companyId })).sent).toBe(1);
      expect(await getMail(m.id)).toMatchObject({ status: "sent", isSimulated: true, transport: "mock" });
    });

    test("stuck processing rows are recovered by the worker", async () => {
      const m = await mail(T);
      const ext = await mail(T, { recipientUserId: null });
      const [a, b] = await outbox.claimDueEmails(5, { companyId: T.companyId, now: new Date() });
      await prisma.emailOutbox.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { lockedUntil: ago(1) } });
      await worker(T).drain();
      expect(await getMail(m.id)).toMatchObject({ status: "failed", lockedBy: null });
      expect((await getMail(ext.id)).lastError).toMatch(/Outcome unknown/);
      expect(await outbox.markSent(a, "late")).toBeNull();
      await prisma.emailOutbox.update({ where: { id: m.id }, data: { scheduledAt: ago(1) } });
      await prisma.job.deleteMany({ where: { companyId: T.companyId } });
      await worker(T).drain();
      expect(await getMail(m.id)).toMatchObject({ status: "sent", attemptCount: 2 });
    });

    test("legacy stuck rows without a lease are recovered", async () => {
      const m = await mail(T);
      await prisma.$executeRaw`UPDATE email_outbox SET status = 'processing', attempt_count = 1, updated_at = now() at time zone 'utc' - interval '1 hour' WHERE id = ${m.id}::uuid`;
      expect(await outbox.recoverStuckEmails({ companyId: T.companyId })).toBe(1);
    });

    test("permanent SMTP rejection is not retried", async () => {
      const m = await mail(T);
      dispatcher.setEmailProviderForTests({ name: "mock", send: async () => { throw Object.assign(new Error("no such user"), { responseCode: 550 }); } });
      await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
      const row = await getMail(m.id);
      expect(row.maxAttempts).toBe(row.attemptCount);
      expect(await outbox.claimDueEmails(5, { companyId: T.companyId, now: later(5) })).toHaveLength(0);
    });
  });

  describe("permissions and configuration", () => {
    test("rules are off by default and nothing runs", async () => {
      await timer(T);
      const res = await api("get", "/automation/rules", T.admin);
      expect(res.body.data.map((r) => [r.ruleType, r.enabled, r.id])).toEqual([[TIMER, false, null], [APPROVAL, false, null]]);
      await worker(T).drain();
      expect(await count("automationDelivery", T)).toBe(0);
    });

    test("only admins configure; leaders read; technicians get nothing", async () => {
      const rule = await enable(T, TIMER);
      expect((await request(app).get("/api/v1/automation/rules")).status).toBe(401);
      for (const p of ["rules", "executions", "deliveries", "status", "catalogue"]) {
        expect((await api("get", `/automation/${p}`, T.tech)).status).toBe(403);
        expect((await api("get", `/automation/${p}`, T.leader)).status).toBe(200);
      }
      for (const u of [T.leader, T.tech]) {
        expect((await api("post", "/automation/rules", u).send({ ruleType: APPROVAL })).status).toBe(403);
        expect((await api("patch", `/automation/rules/${rule.id}`, u).send({ enabled: false })).status).toBe(403);
        expect((await api("post", `/automation/rules/${rule.id}/run`, u)).status).toBe(403);
        expect((await api("put", "/automation/timezone", u).send({ timezone: "UTC" })).status).toBe(403);
      }
    });

    test("validation, duplicates, versions and audit", async () => {
      const post = (b) => api("post", "/automation/rules", T.admin).send(b);
      expect((await post({ ruleType: TIMER, enabled: true })).status).toBe(400);
      expect((await post({ ruleType: TIMER, enabled: true, timezone: "Nowhere/City" })).status).toBe(400);
      expect((await post({ ruleType: "finance.x" })).status).toBe(400);
      expect((await post({ ruleType: APPROVAL, recipientConfig: { userIds: [T.tech.id] } })).status).toBe(400);
      const rule = await enable(T, TIMER);
      expect((await post({ ruleType: TIMER })).status).toBe(409);
      const patch = (b) => api("patch", `/automation/rules/${rule.id}`, T.admin).send(b);
      expect((await patch({ version: 1, conditions: { thresholdHours: 8 } })).body.data.version).toBe(2);
      expect((await patch({ version: 1, enabled: false })).status).toBe(409);
      expect(await count("auditLog", T, { entityType: "automation_rule", actorUserId: T.admin.id })).toBe(2);
    });

    test("changing the time zone recomputes the next run", async () => {
      const rule = await enable(T, APPROVAL, { timezone: "UTC" });
      expect(new Date(rule.nextRunAt).getUTCHours()).toBe(8);
      expect((await api("put", "/automation/timezone", T.admin).send({ timezone: "Asia/Tokyo" })).status).toBe(200);
      const s = await prisma.jobSchedule.findFirst({ where: { companyId: T.companyId } });
      expect(s.timezone).toBe("Asia/Tokyo");
      expect(s.nextRunAt.getUTCHours()).toBe(23);
    });

    test("approval recipients default from the existing notification setting", async () => {
      await prisma.companyNotificationSetting.create({ data: { companyId: T.companyId, notificationType: "time_entry_submitted", enabled: true, recipientConfig: { userIds: [T.tech.id], roleCodes: ["leader"], externalEmails: ["x@y.z"] } } });
      const res = await api("get", "/automation/rules", T.admin);
      expect(res.body.data[1]).toMatchObject({ enabled: false, recipientConfig: { userIds: [], roleCodes: ["leader"] } });
    });
  });

  describe("timer rule", () => {
    test("notifies the employee once and ignores stopped or recent timers", async () => {
      await timer(T, 11);
      await timer(T, 20, { userId: T.admin.id, endTime: ago(2) });
      await timer(T, 2, { userId: T.leader.id });
      const rule = await enable(T, TIMER);
      await worker(T).drain();
      await rerun(T, rule);
      expect(sent.map((m) => m.to)).toEqual([T.tech.email]);
      const inbox = (await api("get", "/notifications", T.tech)).body.data;
      expect(inbox.unread).toBe(1);
      const execs = (await api("get", "/automation/executions", T.admin)).body.data;
      expect(execs).toHaveLength(2);
      expect(execs[0]).toMatchObject({ triggerKind: "manual", status: "succeeded", matchedCount: 1, deliveredCount: 0, skippedCount: 2 });
      const deliveries = (await api("get", "/automation/deliveries", T.admin)).body.data;
      expect(deliveries.every((d) => d.status === "delivered")).toBe(true);
      expect(deliveries.find((d) => d.channel === "email").isSimulated).toBe(true);

      const id = inbox.items[0].id;
      expect((await api("patch", `/notifications/${id}/read`, T.leader)).status).toBe(404);
      expect((await api("patch", `/notifications/${id}/read`, T.tech)).status).toBe(200);
      expect((await api("get", "/notifications", T.tech)).body.data.unread).toBe(0);
    });

    test("concurrent runs and a crash mid-run do not duplicate", async () => {
      await timer(T);
      const rule = await enable(T, TIMER);
      for (let i = 0; i < 3; i += 1) await job(T, { type: "automation.evaluate", payload: { ruleId: rule.id } });
      const claimed = [];
      for (let i = 0; i < 3; i += 1) claimed[i] = await queue.claimJob({ workerId: `w${i}`, perCompanyLimit: 5, companyIds: [T.companyId] });
      await Promise.all(claimed.map((j) => engine.run(j)));
      // None completed: simulate a crash after delivery.
      await worker(T, { clock: () => later(0.05) }).drain();
      await worker(T, { clock: () => later(0.1) }).drain();
      expect(await count("job", T, { id: { in: claimed.map((j) => j.id) }, status: "succeeded" })).toBe(3);
      expect(await count("automationDelivery", T)).toBe(2);
      expect(sent).toHaveLength(1);
    });

    test("stopping the timer withdraws unsent mail and the notification", async () => {
      const e = await timer(T);
      await enable(T, TIMER, { escalation: [{ afterHours: 2 }] });
      await evalOnly(T).drain();
      expect((await api("post", `/time-entries/${e.id}/stop`, T.tech).send({})).status).toBe(200);
      expect(await count("emailOutbox", T, { status: "cancelled" })).toBe(1);
      expect(await count("job", T, { type: "automation.escalate", status: "canceled" })).toBe(1);
      expect((await api("get", "/notifications", T.tech)).body.data.items).toHaveLength(0);
      await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
      expect(sent).toHaveLength(0);
    });

    test("dispatch rechecks state changed outside the service", async () => {
      const e = await timer(T);
      await enable(T, TIMER);
      await evalOnly(T).drain();
      await prisma.timeEntry.update({ where: { id: e.id }, data: { endTime: new Date() } });
      expect((await dispatcher.processEmailOutbox(5, { companyId: T.companyId })).cancelled).toBe(1);
      expect(sent).toHaveLength(0);
    });

    test("escalates to leaders through a delayed job", async () => {
      await timer(T, 11);
      await enable(T, TIMER, { escalation: [{ afterHours: 2, recipientConfig: { roleCodes: ["leader"] } }] });
      await worker(T).drain();
      expect(await count("notification", T, { userId: T.leader.id })).toBe(0);
      await worker(T, { clock: () => later(1.5) }).drain();
      await worker(T, { clock: () => later(2) }).drain();
      expect(await count("notification", T, { userId: T.leader.id, severity: "critical" })).toBe(1);
      expect(await count("job", T, { type: "automation.escalate", status: "succeeded" })).toBe(1);
    });

    test("disabling withdraws unsent mail; re-enabling sends it once", async () => {
      await timer(T);
      const rule = await enable(T, TIMER);
      await evalOnly(T).drain();
      await api("patch", `/automation/rules/${rule.id}`, T.admin).send({ enabled: false });
      expect(await count("emailOutbox", T, { status: "cancelled" })).toBe(1);
      expect((await api("post", `/automation/rules/${rule.id}/run`, T.admin)).status).toBe(409);
      await api("patch", `/automation/rules/${rule.id}`, T.admin).send({ enabled: true });
      await prisma.job.deleteMany({ where: { companyId: T.companyId, type: "email.process_outbox" } });
      await worker(T).drain();
      expect(sent).toHaveLength(1);
      expect(await count("notification", T)).toBe(1);
    });
  });

  describe("approval rule", () => {
    test("sends one digest per approver and skips resolved entries", async () => {
      await submitted(T);
      await submitted(T);
      await submitted(T, 1);
      await submitted(T, 60, { status: "approved" });
      const rule = await enable(T, APPROVAL);
      expect((await api("post", `/automation/rules/${rule.id}/dry-run`, T.admin)).body.data.matchedCount).toBe(2);
      await worker(T, { clock: () => new Date(new Date(rule.nextRunAt).getTime() + 1000) }).drain();
      const mails = await prisma.emailOutbox.findMany({ where: { companyId: T.companyId } });
      expect(mails.map((m) => m.recipientUserId).sort()).toEqual([T.admin.id, T.leader.id].sort());
      expect(mails[0].subject).toMatch(/2 tidsregistreringer/);
      await rerun(T, rule);
      expect(await count("emailOutbox", T)).toBe(2);
    });

    test("a partly resolved digest shrinks; a fully resolved one is cancelled", async () => {
      const a = await submitted(T);
      const b = await submitted(T);
      await rerun(T, await enable(T, APPROVAL, { recipientConfig: { roleCodes: ["leader"] } }), evalOnly(T));
      expect((await api("post", `/time-entries/${a.id}/approve`, T.leader).send({})).status).toBe(200);
      await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
      expect(sent).toHaveLength(1);
      expect(sent[0].subject).toContain("1 tidsregistrering ");
      await api("post", `/time-entries/${b.id}/approve`, T.leader).send({});
      expect((await api("get", "/notifications", T.leader)).body.data.items).toHaveLength(0);
    });

    test("a leader is not reminded of their own entry; admins are the fallback", async () => {
      await submitted(T, 50, { userId: T.leader.id });
      await rerun(T, await enable(T, APPROVAL, { recipientConfig: { roleCodes: ["leader"] } }));
      expect(sent.map((m) => m.to)).toEqual([T.admin.email]);
    });

    test("failed email can be retried by an admin", async () => {
      await submitted(T);
      const rule = await enable(T, APPROVAL, { recipientConfig: { roleCodes: ["leader"] } });
      const good = dispatcher.getProvider();
      dispatcher.setEmailProviderForTests({ name: "mock", send: async () => { throw Object.assign(new Error("rejected"), { responseCode: 550 }); } });
      await rerun(T, rule);
      const d = await prisma.automationDelivery.findFirst({ where: { companyId: T.companyId, channel: "email" } });
      expect(d.status).toBe("failed");
      expect((await api("post", `/automation/deliveries/${d.id}/retry`, T.leader)).status).toBe(403);
      dispatcher.setEmailProviderForTests(good);
      expect((await api("post", `/automation/deliveries/${d.id}/retry`, T.admin)).status).toBe(200);
      await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
      expect((await prisma.automationDelivery.findUnique({ where: { id: d.id } })).status).toBe("delivered");
    });
  });

  test("repeated dead jobs pause the rule and alert admins", async () => {
    const rule = await enable(T, TIMER);
    await prisma.automationRule.update({ where: { id: rule.id }, data: { conditions: { thresholdHours: -1 } } });
    for (let i = 0; i < 4; i += 1) await job(T, { type: "automation.evaluate", payload: { ruleId: rule.id } });
    await worker(T).drain();
    expect((await prisma.automationRule.findUnique({ where: { id: rule.id } })).enabled).toBe(false);
    expect(await count("automationExecution", T, { status: "failed" })).toBe(5);
    expect(await count("notification", T, { userId: T.admin.id, type: "automation.failed" })).toBe(5);
  });

  describe("review fixes", () => {
    test("a slow batch renews each email lease from the current time", async () => {
      process.env.EMAIL_LEASE_MS = "500";
      try {
        const rows = [await mail(T), await mail(T)];
        const seen = [];
        dispatcher.setEmailProviderForTests({
          name: "mock",
          send: async (m) => {
            const row = await prisma.emailOutbox.findFirst({ where: { companyId: T.companyId, recipientEmail: m.to, status: "processing" } });
            seen.push(row.lockedUntil.getTime());
            // The first send outlasts the lease given at claim time.
            if (seen.length === 1) await new Promise((r) => setTimeout(r, 900));
            // Another dispatcher must not be able to reclaim the row being sent.
            else seen.push(await outbox.recoverStuckEmails({ companyId: T.companyId }));
            sent.push(m);
            return { messageId: "m", previewOnly: true };
          },
        });
        const result = await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
        expect(result.sent).toBe(2);
        // The second row's lease was extended when it was handled, well past its claim-time lease.
        expect(seen[1]).toBeGreaterThan(seen[0] + 600);
        expect(seen[2]).toBe(0);
        for (const r of rows) expect(await getMail(r.id)).toMatchObject({ status: "sent", attemptCount: 1 });
      } finally {
        delete process.env.EMAIL_LEASE_MS;
      }
    });

    test("a long single send keeps its lease alive", async () => {
      process.env.EMAIL_LEASE_MS = "300";
      try {
        const m = await mail(T);
        let recovered = 0;
        dispatcher.setEmailProviderForTests({
          name: "mock",
          send: async () => {
            await new Promise((r) => setTimeout(r, 700));
            recovered += (await outbox.claimDueEmails(5, { companyId: T.companyId })).length;
            return { messageId: "m", previewOnly: true };
          },
        });
        expect((await dispatcher.processEmailOutbox(5, { companyId: T.companyId })).sent).toBe(1);
        expect(recovered).toBe(0);
        expect(await getMail(m.id)).toMatchObject({ status: "sent", attemptCount: 1 });
      } finally {
        delete process.env.EMAIL_LEASE_MS;
      }
    });

    test("a removed recipient does not receive queued reminders, and fallback is rechecked", async () => {
      await submitted(T);
      const rule = await enable(T, APPROVAL, { recipientConfig: { userIds: [T.leader.id], roleCodes: [] } });
      await rerun(T, rule, evalOnly(T));
      const queued = () => prisma.emailOutbox.findMany({ where: { companyId: T.companyId, source: "automation" } });
      expect((await queued()).map((m) => m.recipientUserId)).toEqual([T.leader.id]);

      // Replace the leader with the admin while the mail waits.
      const upd = await api("patch", `/automation/rules/${rule.id}`, T.admin).send({ recipientConfig: { userIds: [T.admin.id], roleCodes: [] } });
      expect(upd.status).toBe(200);
      expect((await dispatcher.processEmailOutbox(5, { companyId: T.companyId })).cancelled).toBe(1);
      expect(sent).toHaveLength(0);
      expect((await queued())[0]).toMatchObject({ status: "cancelled", cancelReason: "recipient_removed" });

      // The next run notifies the new recipient once.
      await rerun(T, { id: rule.id });
      expect(sent.map((m) => m.to)).toEqual([T.admin.email]);

      // Fallback: configured recipient stops being a leader, so admins receive instead.
      await api("patch", `/automation/rules/${rule.id}`, T.admin).send({ recipientConfig: { userIds: [], roleCodes: ["leader"] } });
      await submitted(T);
      await prisma.emailOutbox.deleteMany({ where: { companyId: T.companyId } });
      await prisma.automationDelivery.deleteMany({ where: { companyId: T.companyId } });
      sent.length = 0;
      await rerun(T, { id: rule.id }, evalOnly(T));
      expect((await queued()).map((m) => m.recipientUserId)).toEqual([T.leader.id]);
      await prisma.userRole.deleteMany({ where: { companyId: T.companyId, userId: T.leader.id } });
      await dispatcher.processEmailOutbox(5, { companyId: T.companyId });
      expect(sent).toHaveLength(0);
      await rerun(T, { id: rule.id });
      expect(sent.map((m) => m.to)).toEqual([T.admin.email]);
    });

    test("older unread notifications stay reachable", async () => {
      const base = Date.now() - 3600e3;
      await prisma.notification.createMany({
        data: Array.from({ length: 35 }, (_, i) => ({
          companyId: T.companyId, userId: T.tech.id, type: "t", title: `n${i}`, body: "b", dedupKey: `n${i}`,
          createdAt: new Date(base + i * 1000), readAt: i >= 5 ? new Date() : null,
        })),
      });
      const first = (await api("get", "/notifications", T.tech)).body.data;
      expect(first.unread).toBe(5);
      expect(first.items.slice(0, 5).every((n) => !n.readAt)).toBe(true);
      expect(first.hasMore).toBe(true);
      const oldest = first.items.find((n) => n.title === "n0");
      expect(oldest).toBeTruthy();
      expect((await api("patch", `/notifications/${oldest.id}/read`, T.tech)).status).toBe(200);
      const page2 = (await api("get", "/notifications?offset=30", T.tech)).body.data;
      expect(page2.items.length).toBe(5);
      expect(page2.hasMore).toBe(false);
      expect((await api("get", "/notifications?offset=-1", T.tech)).status).toBe(400);
    });
  });

  test("tenant isolation", async () => {
    const O = await tenant();
    await timer(O);
    const mine = await enable(T, TIMER);
    await worker(T).drain();
    expect(await count("automationDelivery", T)).toBe(0);

    const theirs = await enable(O, TIMER);
    await worker(O).drain();
    expect((await api("patch", `/automation/rules/${theirs.id}`, T.admin).send({ enabled: false })).status).toBe(404);
    expect((await api("post", `/automation/rules/${theirs.id}/run`, T.admin)).status).toBe(404);
    expect((await api("post", `/automation/rules/${theirs.id}/dry-run`, T.admin)).status).toBe(404);
    expect((await api("get", "/automation/deliveries", T.admin)).body.data).toHaveLength(0);
    expect((await api("get", "/automation/executions", T.admin)).body.data.every((e) => e.ruleId === mine.id)).toBe(true);
    expect((await api("post", "/automation/rules", T.admin).send({ ruleType: APPROVAL, recipientConfig: { userIds: [O.leader.id] } })).status).toBe(400);
    const n = await prisma.notification.findFirst({ where: { companyId: O.companyId } });
    expect((await api("patch", `/notifications/${n.id}/read`, T.admin)).status).toBe(404);

    // A forged payload cannot reach another company's rule.
    const forged = await job(T, { type: "automation.evaluate", payload: { ruleId: theirs.id, companyId: O.companyId } });
    await worker(T).drain();
    expect((await getJob(forged.id)).status).toBe("dead");
    await expect(prisma.notification.create({ data: { companyId: T.companyId, userId: O.tech.id, type: "x", title: "x", body: "x", dedupKey: "x" } })).rejects.toThrow();
  });
});
