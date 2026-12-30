const crypto = require("crypto");
const { Prisma } = require("@prisma/client");
const { prisma } = require("../lib/prisma");
const { ts } = require("../lib/sqlTime");
const { recordAuditLog } = require("../services/auditLogService");
const { jobBackoffMs, planDueRun } = require("./schedule");

class PermanentJobError extends Error {
  constructor(message) {
    super(message);
    this.permanent = true;
  }
}
class LeaseLostError extends Error {
  constructor() {
    super("Job lease lost");
    this.leaseLost = true;
  }
}

const errorText = (err) => String(err?.message || err || "Unknown error").slice(0, 2000);
const ACTIVE = ["queued", "running", "failed"];

/** Insert a job unless the idempotency key exists. Safe inside a caller's transaction. */
const enqueueJob = async (
  { companyId, type, payload = {}, idempotencyKey, runAt = new Date(), scheduledFor, priority = 0, maxAttempts = 3, jobScheduleId = null },
  tx = prisma
) => {
  const [job] = await tx.job.createManyAndReturn({
    data: [{ companyId, type, payload, idempotencyKey, runAt, scheduledFor: scheduledFor || runAt, priority, maxAttempts, jobScheduleId }],
    skipDuplicates: true,
  });
  return job || null;
};

const scopeSql = (companyIds) => (companyIds ? Prisma.sql`AND x.company_id = ANY(${companyIds}::uuid[])` : Prisma.empty);

/** Turn due schedules into jobs. Inserting and advancing share one transaction. */
const fireDueSchedules = async ({ now = new Date(), limit = 50, companyIds, maxAttemptsFor } = {}) =>
  prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw`
      SELECT x.id FROM job_schedules x JOIN companies c ON c.id = x.company_id
      WHERE x.enabled AND x.next_run_at <= ${ts(now)} AND c.status = 'active' AND c.deleted_at IS NULL ${scopeSql(companyIds)}
      ORDER BY x.next_run_at LIMIT ${limit} FOR UPDATE OF x SKIP LOCKED`;
    let fired = 0;
    for (const { id } of due) {
      const s = await tx.jobSchedule.findUnique({ where: { id } });
      let plan;
      try {
        plan = planDueRun(s, now);
      } catch (err) {
        await tx.jobSchedule.update({ where: { id }, data: { enabled: false } });
        await recordAuditLog({ tx, companyId: s.companyId, action: "status_change", entityType: "job_schedule", entityId: id, details: { enabled: false, reason: errorText(err) } });
        continue;
      }
      if (plan.fire) {
        const job = await enqueueJob(
          {
            companyId: s.companyId,
            type: s.type,
            payload: s.payload,
            idempotencyKey: `${s.id}:${plan.scheduledFor.toISOString()}`,
            runAt: now,
            scheduledFor: plan.scheduledFor,
            jobScheduleId: s.id,
            maxAttempts: maxAttemptsFor ? await maxAttemptsFor(tx, s) : 3,
          },
          tx
        );
        if (job) {
          fired += 1;
          await recordAuditLog({
            tx,
            companyId: s.companyId,
            action: "create",
            entityType: "job",
            entityId: job.id,
            details: { type: s.type, scheduleId: s.id, trigger: "schedule" },
          });
        }
      }
      await tx.jobSchedule.update({ where: { id }, data: { nextRunAt: plan.nextRunAt, ...(plan.fire ? { lastRunAt: now } : {}) } });
      await recordAuditLog({
        tx,
        companyId: s.companyId,
        action: "update",
        entityType: "job_schedule",
        entityId: id,
        details: { fired: Boolean(plan.fire), nextRunAt: plan.nextRunAt },
      });
    }
    return fired;
  }, { timeout: 20000 });

/**
 * Claim one due job. A per-company advisory lock makes the concurrency cap
 * hold across workers.
 */
const claimJob = async ({ workerId, leaseMs = 60000, perCompanyLimit = 2, now = new Date(), companyIds } = {}) =>
  prisma.$transaction(async (tx) => {
    const companies = await tx.$queryRaw`
      SELECT x.company_id AS id FROM jobs x JOIN companies c ON c.id = x.company_id
      WHERE x.status IN ('queued', 'failed') AND x.run_at <= ${ts(now)}
        AND c.status = 'active' AND c.deleted_at IS NULL ${scopeSql(companyIds)}
        AND (SELECT count(*) FROM jobs r WHERE r.company_id = x.company_id AND r.status = 'running') < ${perCompanyLimit}
      GROUP BY x.company_id ORDER BY max(x.priority) DESC, min(x.run_at) LIMIT 10`;
    for (const { id: companyId } of companies) {
      const [{ locked }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${"jobs:" + companyId})) AS locked`;
      if (!locked) continue;
      const running = await tx.job.count({ where: { companyId, status: "running" } });
      if (running >= perCompanyLimit) continue;
      const [row] = await tx.$queryRaw`
        SELECT id FROM jobs WHERE company_id = ${companyId}::uuid AND status IN ('queued', 'failed') AND run_at <= ${ts(now)}
        ORDER BY priority DESC, run_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
      if (!row) continue;
      const job = await tx.job.update({
        where: { id: row.id },
        data: { status: "running", attempts: { increment: 1 }, lockedBy: `${workerId}:${crypto.randomUUID()}`, lockedUntil: new Date(now.getTime() + leaseMs) },
      });
      await tx.jobAttempt.create({ data: { companyId, jobId: job.id, attempt: job.attempts, workerId, startedAt: now } });
      await recordAuditLog({
        tx,
        companyId,
        action: "status_change",
        entityType: "job",
        entityId: job.id,
        details: { type: job.type, status: "running", attempts: job.attempts },
      });
      return job;
    }
    return null;
  });

const leaseWhere = (job) => ({ id: job.id, companyId: job.companyId, status: "running", lockedBy: job.lockedBy });

const extendLease = async (job, leaseMs, now = new Date()) =>
  (await prisma.job.updateMany({ where: leaseWhere(job), data: { lockedUntil: new Date(now.getTime() + leaseMs) } })).count === 1;

/** Lock the job row inside a handler transaction so a stale worker cannot write. */
const assertLease = async (tx, job) => {
  const rows = await tx.$queryRaw`SELECT id FROM jobs WHERE id = ${job.id}::uuid AND status = 'running' AND locked_by = ${job.lockedBy} FOR SHARE`;
  if (!rows.length) throw new LeaseLostError();
};

const closeAttempt = (tx, job, status, now, error = null) =>
  tx.jobAttempt.updateMany({ where: { companyId: job.companyId, jobId: job.id, status: "running" }, data: { status, error, finishedAt: now } });

const completeJob = async (job, result, now = new Date()) =>
  prisma.$transaction(async (tx) => {
    const { count } = await tx.job.updateMany({
      where: leaseWhere(job),
      data: { status: "succeeded", result: result ?? undefined, lastError: null, lockedBy: null, lockedUntil: null, finishedAt: now },
    });
    if (!count) return false;
    await closeAttempt(tx, job, "succeeded", now);
    await recordAuditLog({
      tx,
      companyId: job.companyId,
      action: "status_change",
      entityType: "job",
      entityId: job.id,
      details: { type: job.type, status: "succeeded" },
    });
    return true;
  });

const settleFailure = async (tx, job, err, { now, onFailure, attemptStatus }) => {
  const dead = Boolean(err?.permanent) || job.attempts >= job.maxAttempts;
  const lastError = errorText(err);
  const status = dead ? "dead" : "failed";
  const { count } = await tx.job.updateMany({
    where: leaseWhere(job),
    data: {
      status,
      lastError,
      lockedBy: null,
      lockedUntil: null,
      ...(dead ? { finishedAt: now } : { runAt: new Date(now.getTime() + jobBackoffMs(job.attempts)) }),
    },
  });
  if (!count) return null;
  await closeAttempt(tx, job, attemptStatus || status, now, lastError);
  await recordAuditLog({
    tx,
    companyId: job.companyId,
    action: "status_change",
    entityType: "job",
    entityId: job.id,
    details: { type: job.type, status, attempts: job.attempts, lastError },
  });
  if (onFailure) await onFailure(tx, job, { dead, lastError, now });
  return status;
};

/** @returns {Promise<"failed"|"dead"|null>} null when the lease was lost */
const failJob = (job, err, { now = new Date(), onFailure } = {}) =>
  prisma.$transaction((tx) => settleFailure(tx, job, err, { now, onFailure: onFailure }));

/** Return jobs whose worker died. A job that keeps crashing eventually dies. */
const recoverExpiredJobs = async ({ now = new Date(), onFailure, companyIds } = {}) => {
  const expired = await prisma.job.findMany({
    where: { status: "running", lockedUntil: { lt: now }, ...(companyIds ? { companyId: { in: companyIds } } : {}) },
    take: 100,
  });
  let recovered = 0;
  for (const job of expired) {
    const status = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw`SELECT id FROM jobs WHERE id = ${job.id}::uuid AND status = 'running' AND locked_until < ${ts(now)} FOR UPDATE SKIP LOCKED`;
      if (!rows.length) return null;
      return settleFailure(tx, job, new Error("Lease expired: worker stopped responding"), { now, onFailure: onFailure, attemptStatus: "lease_expired" });
    });
    if (status) recovered += 1;
  }
  return recovered;
};

/** Give a job back on shutdown without spending an attempt. */
const releaseJob = (job, now = new Date()) =>
  prisma.$transaction(async (tx) => {
    const { count } = await tx.job.updateMany({
      where: leaseWhere(job),
      data: { status: "queued", attempts: { decrement: 1 }, lockedBy: null, lockedUntil: null, runAt: now },
    });
    if (!count) return false;
    await closeAttempt(tx, job, "released", now);
    await recordAuditLog({
      tx,
      companyId: job.companyId,
      action: "status_change",
      entityType: "job",
      entityId: job.id,
      details: { type: job.type, status: "queued", reason: "released" },
    });
    return true;
  });

module.exports = { ACTIVE, PermanentJobError, LeaseLostError, errorText, enqueueJob, fireDueSchedules, claimJob, extendLease, assertLease, completeJob, failJob, recoverExpiredJobs, releaseJob };
