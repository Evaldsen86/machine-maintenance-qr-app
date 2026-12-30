-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'dead', 'canceled');

-- AlterTable
ALTER TABLE "email_outbox" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "is_simulated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "locked_by" TEXT,
ADD COLUMN     "locked_until" TIMESTAMP(3),
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'system',
ADD COLUMN     "transport" TEXT;

-- CreateTable
CREATE TABLE "job_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "cron" TEXT,
    "interval_seconds" INTEGER,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "last_run_at" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "catch_up_policy" TEXT NOT NULL DEFAULT 'run_once',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduled_for" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "locked_by" TEXT,
    "locked_until" TIMESTAMP(3),
    "idempotency_key" TEXT NOT NULL,
    "job_schedule_id" UUID,
    "last_error" TEXT,
    "result" JSONB,
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "worker_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "worker_heartbeats" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "rule_type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "trigger" TEXT NOT NULL DEFAULT 'schedule',
    "schedule" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "recipient_config" JSONB NOT NULL DEFAULT '{}',
    "email_enabled" BOOLEAN NOT NULL DEFAULT true,
    "in_app_enabled" BOOLEAN NOT NULL DEFAULT true,
    "in_app_severity" TEXT NOT NULL DEFAULT 'warning',
    "delivery_mode" TEXT NOT NULL DEFAULT 'individual',
    "escalation" JSONB NOT NULL DEFAULT '[]',
    "retry_policy" JSONB NOT NULL DEFAULT '{"maxAttempts":3}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_executions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "rule_snapshot" JSONB NOT NULL DEFAULT '{}',
    "job_id" UUID,
    "trigger_kind" TEXT NOT NULL,
    "scheduled_for" TIMESTAMP(3) NOT NULL,
    "dedup_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "matched_count" INTEGER NOT NULL DEFAULT 0,
    "delivered_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_deliveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "execution_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "occurrence_key" TEXT NOT NULL,
    "step" TEXT NOT NULL DEFAULT 'initial',
    "channel" TEXT NOT NULL,
    "recipient_key" TEXT NOT NULL,
    "recipient_user_id" UUID,
    "dedup_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "notification_id" UUID,
    "email_outbox_id" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" UUID,
    "link_path" TEXT,
    "read_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "dedup_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_schedules_enabled_next_run_at_idx" ON "job_schedules"("enabled", "next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "job_schedules_company_id_key_key" ON "job_schedules"("company_id", "key");

-- CreateIndex
CREATE INDEX "jobs_status_run_at_priority_idx" ON "jobs"("status", "run_at", "priority");

-- CreateIndex
CREATE INDEX "jobs_company_id_status_idx" ON "jobs"("company_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_company_id_id_key" ON "jobs"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_company_id_idempotency_key_key" ON "jobs"("company_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "job_attempts_company_id_job_id_idx" ON "job_attempts"("company_id", "job_id");

-- CreateIndex
CREATE INDEX "automation_rules_company_id_enabled_idx" ON "automation_rules"("company_id", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_company_id_id_key" ON "automation_rules"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_company_id_rule_type_name_key" ON "automation_rules"("company_id", "rule_type", "name");

-- CreateIndex
CREATE INDEX "automation_executions_company_id_created_at_idx" ON "automation_executions"("company_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_executions_company_id_id_key" ON "automation_executions"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_executions_company_id_dedup_key_key" ON "automation_executions"("company_id", "dedup_key");

-- CreateIndex
CREATE INDEX "automation_deliveries_company_id_created_at_idx" ON "automation_deliveries"("company_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_deliveries_company_id_entity_type_entity_id_idx" ON "automation_deliveries"("company_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "automation_deliveries_company_id_email_outbox_id_idx" ON "automation_deliveries"("company_id", "email_outbox_id");

-- CreateIndex
CREATE INDEX "automation_deliveries_company_id_notification_id_idx" ON "automation_deliveries"("company_id", "notification_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_deliveries_company_id_dedup_key_key" ON "automation_deliveries"("company_id", "dedup_key");

-- CreateIndex
CREATE INDEX "notifications_company_id_user_id_created_at_idx" ON "notifications"("company_id", "user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_company_id_dedup_key_key" ON "notifications"("company_id", "dedup_key");

-- CreateIndex
CREATE UNIQUE INDEX "users_company_id_id_key" ON "users"("company_id", "id");

-- CreateIndex
CREATE INDEX "email_outbox_status_scheduled_at_idx" ON "email_outbox"("status", "scheduled_at");

-- AddForeignKey
ALTER TABLE "job_schedules" ADD CONSTRAINT "job_schedules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_attempts" ADD CONSTRAINT "job_attempts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_attempts" ADD CONSTRAINT "job_attempts_company_id_job_id_fkey" FOREIGN KEY ("company_id", "job_id") REFERENCES "jobs"("company_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_executions" ADD CONSTRAINT "automation_executions_company_id_rule_id_fkey" FOREIGN KEY ("company_id", "rule_id") REFERENCES "automation_rules"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_deliveries" ADD CONSTRAINT "automation_deliveries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_deliveries" ADD CONSTRAINT "automation_deliveries_company_id_rule_id_fkey" FOREIGN KEY ("company_id", "rule_id") REFERENCES "automation_rules"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_deliveries" ADD CONSTRAINT "automation_deliveries_company_id_execution_id_fkey" FOREIGN KEY ("company_id", "execution_id") REFERENCES "automation_executions"("company_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_company_id_user_id_fkey" FOREIGN KEY ("company_id", "user_id") REFERENCES "users"("company_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Label earlier console previews as simulated.
UPDATE "email_outbox" SET "is_simulated" = true, "transport" = 'console'
WHERE "status" = 'sent' AND "provider_message_id" LIKE 'console-%';
