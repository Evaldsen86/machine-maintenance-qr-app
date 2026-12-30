-- P1-6 independent time-entry statuses and one running timer.
-- Does not modify 20250701120000_phase6a_init.

CREATE TYPE "TimeEntryApprovalStatus" AS ENUM ('draft', 'running', 'submitted', 'correction_requested', 'approved', 'rejected');
CREATE TYPE "TimeEntryPayrollStatus" AS ENUM ('not_eligible', 'eligible', 'exported', 'adjusted');
CREATE TYPE "TimeEntryBillingStatus" AS ENUM ('not_billable', 'unbilled', 'partially_billed', 'billed');

ALTER TABLE "time_entries" ADD COLUMN "approval_status" "TimeEntryApprovalStatus";
ALTER TABLE "time_entries" ADD COLUMN "payroll_status" "TimeEntryPayrollStatus";
ALTER TABLE "time_entries" ADD COLUMN "billing_status" "TimeEntryBillingStatus";
ALTER TABLE "time_entries" ADD COLUMN "archived_at" TIMESTAMP(3);
ALTER TABLE "time_entries" ADD COLUMN "archived_by_user_id" UUID;
ALTER TABLE "time_entries" ADD COLUMN "migration_hold_reason" TEXT;

-- Recover archived rows from the latest audit transition, then from approval timestamps.
WITH archived_source AS (
  SELECT
    te.id,
    COALESCE(
      (
        SELECT COALESCE(al.details->>'fromStatus', al.details->>'from')
        FROM "audit_logs" al
        WHERE al.company_id = te.company_id
          AND al.entity_type = 'time_entry'
          AND al.entity_id = te.id
          AND COALESCE(al.details->>'fromStatus', al.details->>'from') IS NOT NULL
        ORDER BY al.created_at DESC
        LIMIT 1
      ),
      CASE
        WHEN te.approved_at IS NOT NULL THEN 'approved'
        WHEN te.rejected_at IS NOT NULL THEN 'rejected'
        ELSE NULL
      END
    ) AS prior_status
  FROM "time_entries" te
  WHERE te.status = 'archived'
)
UPDATE "time_entries" te
SET
  "archived_at" = COALESCE(te."archived_at", te."updated_at"),
  "approval_status" = CASE
    WHEN src.prior_status IN ('approved', 'exported_to_payroll', 'invoiced') THEN 'approved'::"TimeEntryApprovalStatus"
    WHEN src.prior_status = 'rejected' THEN 'rejected'::"TimeEntryApprovalStatus"
    ELSE te."approval_status"
  END,
  "migration_hold_reason" = CASE
    WHEN src.prior_status IS NULL THEN 'archived_prior_status_unresolved'
    ELSE te."migration_hold_reason"
  END
FROM archived_source src
WHERE te.id = src.id;

UPDATE "time_entries" te
SET
  "approval_status" = CASE
    WHEN te.status = 'draft' THEN 'draft'::"TimeEntryApprovalStatus"
    WHEN te.status = 'active' AND te.end_time IS NULL THEN 'running'::"TimeEntryApprovalStatus"
    WHEN te.status = 'active' AND te.end_time IS NOT NULL THEN 'draft'::"TimeEntryApprovalStatus"
    WHEN te.status = 'submitted' THEN 'submitted'::"TimeEntryApprovalStatus"
    WHEN te.status = 'correction_requested' THEN 'correction_requested'::"TimeEntryApprovalStatus"
    WHEN te.status = 'rejected' THEN 'rejected'::"TimeEntryApprovalStatus"
    WHEN te.status IN ('approved', 'exported_to_payroll', 'invoiced') THEN 'approved'::"TimeEntryApprovalStatus"
    WHEN te.status = 'archived' THEN COALESCE(te."approval_status", 'draft'::"TimeEntryApprovalStatus")
    ELSE 'draft'::"TimeEntryApprovalStatus"
  END
WHERE te."approval_status" IS NULL
   OR te.status <> 'archived';

-- Evidence in payroll/invoice lines wins over the old combined status.
UPDATE "time_entries" te
SET
  "payroll_status" = CASE
    WHEN EXISTS (
      SELECT 1 FROM "payroll_export_lines" pel
      WHERE pel.time_entry_id = te.id AND pel.company_id = te.company_id
    ) THEN 'exported'::"TimeEntryPayrollStatus"
    WHEN te."approval_status" = 'approved' THEN 'eligible'::"TimeEntryPayrollStatus"
    ELSE 'not_eligible'::"TimeEntryPayrollStatus"
  END,
  "billing_status" = CASE
    WHEN EXISTS (
      SELECT 1
      FROM "invoice_time_lines" itl
      JOIN "invoices" inv ON inv.id = itl.invoice_id
      WHERE itl.time_entry_id = te.id
        AND itl.company_id = te.company_id
        AND inv.status NOT IN ('draft', 'void')
        AND inv.deleted_at IS NULL
    ) THEN 'billed'::"TimeEntryBillingStatus"
    WHEN te.status = 'invoiced' THEN 'billed'::"TimeEntryBillingStatus"
    WHEN te."approval_status" = 'approved' AND te.billable_minutes > 0 THEN 'unbilled'::"TimeEntryBillingStatus"
    ELSE 'not_billable'::"TimeEntryBillingStatus"
  END;

UPDATE "time_entries" te
SET "migration_hold_reason" = CASE
  WHEN te.status = 'exported_to_payroll' AND NOT EXISTS (
    SELECT 1 FROM "payroll_export_lines" pel WHERE pel.time_entry_id = te.id
  ) THEN COALESCE(te."migration_hold_reason", 'exported_without_payroll_line')
  WHEN te.status = 'invoiced' AND NOT EXISTS (
    SELECT 1 FROM "invoice_time_lines" itl WHERE itl.time_entry_id = te.id
  ) THEN COALESCE(te."migration_hold_reason", 'invoiced_without_invoice_line')
  WHEN te.status = 'invoiced' AND NOT EXISTS (
    SELECT 1 FROM "payroll_export_lines" pel WHERE pel.time_entry_id = te.id
  ) THEN COALESCE(te."migration_hold_reason", 'invoiced_without_payroll_line')
  WHEN te."approval_status" <> 'approved' AND (
    EXISTS (SELECT 1 FROM "payroll_export_lines" pel WHERE pel.time_entry_id = te.id)
    OR EXISTS (SELECT 1 FROM "invoice_time_lines" itl WHERE itl.time_entry_id = te.id)
  ) THEN COALESCE(te."migration_hold_reason", 'unapproved_with_financial_lines')
  ELSE te."migration_hold_reason"
END;

-- Keep the newest running timer per user; hold extras so the unique index can be created.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY company_id, user_id ORDER BY start_time DESC, id DESC) AS rn
  FROM "time_entries"
  WHERE "approval_status" = 'running' AND "deleted_at" IS NULL
)
UPDATE "time_entries" te
SET
  "approval_status" = 'draft',
  "end_time" = COALESCE(te."end_time", NOW()),
  "migration_hold_reason" = COALESCE(te."migration_hold_reason", 'duplicate_running_timer')
FROM ranked
WHERE te.id = ranked.id AND ranked.rn > 1;

-- Unapproved rows cannot carry payroll or billing eligibility.
UPDATE "time_entries"
SET
  "payroll_status" = 'not_eligible',
  "billing_status" = 'not_billable'
WHERE "approval_status" <> 'approved';

ALTER TABLE "time_entries" ALTER COLUMN "approval_status" SET DEFAULT 'draft';
ALTER TABLE "time_entries" ALTER COLUMN "payroll_status" SET DEFAULT 'not_eligible';
ALTER TABLE "time_entries" ALTER COLUMN "billing_status" SET DEFAULT 'not_billable';
ALTER TABLE "time_entries" ALTER COLUMN "approval_status" SET NOT NULL;
ALTER TABLE "time_entries" ALTER COLUMN "payroll_status" SET NOT NULL;
ALTER TABLE "time_entries" ALTER COLUMN "billing_status" SET NOT NULL;

ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_archived_by_user_id_fkey"
  FOREIGN KEY ("archived_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_financial_requires_approval"
  CHECK (
    "approval_status" = 'approved'
    OR ("payroll_status" = 'not_eligible' AND "billing_status" = 'not_billable')
  );

CREATE UNIQUE INDEX "time_entries_one_running_timer"
  ON "time_entries" ("company_id", "user_id")
  WHERE "approval_status" = 'running' AND "deleted_at" IS NULL;

CREATE INDEX "time_entries_company_id_approval_status_idx" ON "time_entries"("company_id", "approval_status");
CREATE INDEX "time_entries_company_id_user_id_approval_status_idx" ON "time_entries"("company_id", "user_id", "approval_status");
CREATE INDEX "time_entries_company_id_payroll_status_idx" ON "time_entries"("company_id", "payroll_status");
CREATE INDEX "time_entries_company_id_billing_status_idx" ON "time_entries"("company_id", "billing_status");
CREATE INDEX "time_entries_company_id_archived_at_idx" ON "time_entries"("company_id", "archived_at");
