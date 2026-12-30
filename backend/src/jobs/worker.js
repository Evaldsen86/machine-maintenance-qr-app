// Background worker: node src/jobs/worker.js [--once]
const os = require("os");
const crypto = require("crypto");

if (require.main === module) process.env.PRISMA_QUERY_LOG = "off";
require("../config/env");
const { prisma } = require("../lib/prisma");
const queue = require("./queue");
const { processEmailOutbox, getProvider } = require("../email/emailDispatcher");
const { companiesWithDueEmails } = require("../email/emailOutboxService");
const engine = require("../automation/engine");
const uninvoicedOverviewService = require("../services/uninvoicedOverviewService");

const DAY = 24 * 3600 * 1000;
const num = (key, fallback) => {
  const v = Number(process.env[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

const log = (event, fields = {}) => {
  if (process.env.NODE_ENV !== "test") console.log(JSON.stringify({ at: new Date().toISOString(), service: "worker", event, ...fields }));
};

const handlers = {
  "automation.evaluate": (job, { now }) => engine.run(job, now),
  "automation.escalate": (job, { now }) => engine.run(job, now),
  "email.process_outbox": async (job, { clock }) => {
    const total = { sent: 0, failed: 0, cancelled: 0 };
    for (let i = 0; i < 10; i += 1) {
      const r = await processEmailOutbox(20, { companyId: job.companyId, now: clock() });
      for (const k of Object.keys(total)) total[k] += r[k];
      if (r.processed < 20) break;
    }
    return total;
  },
  "jobs.prune": async (job, { now }) => pruneCompanyJobs(job.companyId, now, job.id),
  "billing.uninvoiced_reminders": async (job, { now }) =>
    uninvoicedOverviewService.runRemindersForCompany(job.companyId, now),
};

/** Queue at most one outbox job per company that has mail waiting. */
const enqueueOutboxJobs = async (now, companyIds) => {
  for (const companyId of await companiesWithDueEmails(now)) {
    if (companyIds && !companyIds.includes(companyId)) continue;
    await prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${"outbox:" + companyId})) AS locked`;
      if (!locked) return;
      const recent = await tx.job.findFirst({
        where: {
          companyId,
          type: "email.process_outbox",
          // Back off for a while after a dead job instead of looping on it.
          OR: [{ status: { in: queue.ACTIVE } }, { status: "dead", finishedAt: { gt: new Date(now.getTime() - 10 * 60000) } }],
        },
        select: { id: true },
      });
      if (!recent) {
        const created = await queue.enqueueJob({ companyId, type: "email.process_outbox", runAt: now, idempotencyKey: `outbox:${crypto.randomUUID()}` }, tx);
        if (created) {
          const { recordAuditLog } = require("../services/auditLogService");
          await recordAuditLog({
            tx,
            companyId,
            action: "create",
            entityType: "job",
            entityId: created.id,
            details: { type: "email.process_outbox", trigger: "outbox" },
          });
        }
      }
    });
  }
};

const enqueueUninvoicedReminderJobs = async (now, companyIds) => {
  const companies = await prisma.company.findMany({
    where: {
      status: "active",
      deletedAt: null,
      ...(companyIds ? { id: { in: companyIds } } : {}),
    },
    select: { id: true },
  });
  const day = now.toISOString().slice(0, 10);
  for (const { id: companyId } of companies) {
    await prisma.$transaction(async (tx) => {
      const created = await queue.enqueueJob(
        {
          companyId,
          type: "billing.uninvoiced_reminders",
          runAt: now,
          idempotencyKey: `uninvoiced-reminders:${day}`,
        },
        tx
      );
      if (!created) return;
      const { recordAuditLog } = require("../services/auditLogService");
      await recordAuditLog({
        tx,
        companyId,
        action: "create",
        entityType: "job",
        entityId: created.id,
        details: { type: "billing.uninvoiced_reminders", trigger: "schedule" },
      });
    });
  }
};

const enqueuePruneJobs = async (now, companyIds) => {
  const companies = await prisma.job.groupBy({ by: ["companyId"], where: companyIds ? { companyId: { in: companyIds } } : {} });
  for (const { companyId } of companies) {
    await prisma.$transaction(async (tx) => {
      const created = await queue.enqueueJob({ companyId, type: "jobs.prune", runAt: now, priority: -10, idempotencyKey: `prune:${now.toISOString().slice(0, 10)}` }, tx);
      if (!created) return;
      const { recordAuditLog } = require("../services/auditLogService");
      await recordAuditLog({
        tx,
        companyId,
        action: "create",
        entityType: "job",
        entityId: created.id,
        details: { type: "jobs.prune", trigger: "schedule" },
      });
    });
  }
};

const maxAttemptsFor = async (tx, schedule) => {
  if (!schedule.payload?.ruleId) return 3;
  return engine.maxAttemptsOf(await tx.automationRule.findFirst({ where: { companyId: schedule.companyId, id: schedule.payload.ruleId } }));
};

const createWorker = (opts = {}) => {
  const workerId = opts.workerId || `${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  const leaseMs = opts.leaseMs || num("WORKER_LEASE_MS", 60000);
  const pollMs = opts.pollMs || num("WORKER_POLL_MS", 5000);
  const concurrency = opts.concurrency || num("WORKER_CONCURRENCY", 4);
  const perCompanyLimit = opts.perCompanyLimit || num("WORKER_COMPANY_CONCURRENCY", 2);
  const registry = opts.handlers || handlers;
  const clock = opts.clock || (() => new Date());
  const { companyIds } = opts;
  const onFailure = engine.onJobFailure;
  const inFlight = new Map();
  let stopping = false;
  let lastPrune = 0;
  let wake = null;

  const execute = async (job) => {
    const extend = () => queue.extendLease(job, leaseMs, clock()).catch((err) => log("lease_extend_failed", { jobId: job.id, error: err.message }));
    const beat = setInterval(extend, Math.max(100, Math.floor(leaseMs / 3)));
    try {
      const handler = registry[job.type];
      if (!handler) throw new queue.PermanentJobError(`No handler for job type ${job.type}`);
      const result = await handler(job, { now: clock(), clock });
      const ok = await queue.completeJob(job, result, clock());
      log(ok ? "job_succeeded" : "lease_lost", { jobId: job.id, companyId: job.companyId, type: job.type });
    } catch (err) {
      if (err.leaseLost) return log("lease_lost", { jobId: job.id });
      const status = await queue.failJob(job, err, { now: clock(), onFailure });
      log("job_failed", { jobId: job.id, companyId: job.companyId, type: job.type, attempt: job.attempts, status: status || "lease_lost", error: queue.errorText(err) });
    } finally {
      clearInterval(beat);
    }
  };

  const heartbeat = () => {
    const now = new Date();
    return prisma.workerHeartbeat.upsert({ where: { id: workerId }, create: { id: workerId, lastSeenAt: now }, update: { lastSeenAt: now } });
  };

  const maintain = async () => {
    const now = clock();
    await heartbeat();
    const recovered = await queue.recoverExpiredJobs({ now, onFailure, companyIds });
    if (recovered) log("jobs_recovered", { count: recovered });
    await queue.fireDueSchedules({ now, companyIds, maxAttemptsFor });
    await enqueueOutboxJobs(now, companyIds);
    await enqueueUninvoicedReminderJobs(now, companyIds);
    if (now.getTime() - lastPrune > 3600 * 1000) {
      lastPrune = now.getTime();
      await enqueuePruneJobs(now, companyIds);
      await prisma.workerHeartbeat.deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - DAY) } } });
    }
  };

  const claim = () => queue.claimJob({ workerId, leaseMs, perCompanyLimit, now: clock(), companyIds });

  /** Run everything currently due, including work it creates. */
  const drain = async () => {
    let ran = 0;
    // Bounded so a handler that makes no progress cannot spin forever.
    for (let round = 0; round < 20; round += 1) {
      await maintain();
      let batch = 0;
      for (let job = await claim(); job; job = await claim()) {
        await execute(job);
        batch += 1;
      }
      ran += batch;
      if (!batch) break;
    }
    return ran;
  };

  const loop = async () => {
    while (!stopping) {
      try {
        await maintain();
        while (!stopping && inFlight.size < concurrency) {
          const job = await claim();
          if (!job) break;
          const p = execute(job)
            .catch((err) => log("job_error", { jobId: job.id, error: err.message }))
            .finally(() => {
              inFlight.delete(job.id);
              if (wake) wake();
            });
          inFlight.set(job.id, { job, p });
        }
      } catch (err) {
        log("loop_error", { error: err.message });
      }
      if (!stopping) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, pollMs);
          wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        wake = null;
      }
    }
  };

  /** Stop claiming, let running jobs finish, then release stragglers. */
  const stop = async (graceMs = 20000) => {
    stopping = true;
    if (wake) wake();
    let timer;
    await Promise.race([Promise.allSettled([...inFlight.values()].map((x) => x.p)), new Promise((r) => (timer = setTimeout(r, graceMs)))]);
    clearTimeout(timer);
    for (const { job } of inFlight.values()) await queue.releaseJob(job, clock()).catch(() => {});
    await prisma.workerHeartbeat.deleteMany({ where: { id: workerId } }).catch(() => {});
  };

  return { workerId, drain, loop, stop, execute };
};

const main = async () => {
  await prisma.$connect();
  const worker = createWorker();
  log("started", { workerId: worker.workerId, emailProvider: getProvider().name });
  if (process.argv.includes("--once")) {
    log("drained", { jobs: await worker.drain() });
    await worker.stop();
    await prisma.$disconnect();
    return;
  }
  const shutdown = async (signal) => {
    log("stopping", { signal });
    await worker.stop();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  await worker.loop();
};

if (require.main === module) {
  main().catch((err) => {
    console.error("[worker] failed to start:", err.message);
    process.exit(1);
  });
}

const pruneCompanyJobs = async (companyId, now = new Date(), pruneJobId = null) => {
  const cutoff = new Date(now.getTime() - num("JOB_RETENTION_DAYS", 30) * DAY);
  return prisma.$transaction(async (tx) => {
    const jobs = await tx.job.deleteMany({ where: { companyId, status: { in: ["succeeded", "canceled"] }, finishedAt: { lt: cutoff } } });
    const executions = await tx.automationExecution.deleteMany({
      where: { companyId, createdAt: { lt: cutoff }, status: { in: ["succeeded", "skipped"] }, deliveries: { none: {} } },
    });
    if (jobs.count || executions.count) {
      const { recordAuditLog } = require("../services/auditLogService");
      await recordAuditLog({
        tx,
        companyId,
        action: "delete",
        entityType: "job",
        entityId: pruneJobId,
        details: { prunedJobs: jobs.count, prunedExecutions: executions.count },
      });
    }
    return { jobs: jobs.count, executions: executions.count };
  });
};

module.exports = { createWorker, handlers, pruneCompanyJobs, enqueueOutboxJobs, enqueuePruneJobs, enqueueUninvoicedReminderJobs };
