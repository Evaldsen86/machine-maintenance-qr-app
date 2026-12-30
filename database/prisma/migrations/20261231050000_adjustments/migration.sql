-- P1-12 adjustments and reversals.
-- Does not modify earlier applied migrations.

CREATE TABLE "financial_adjustments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "time_entry_id" UUID NOT NULL,
    "payroll_export_id" UUID,
    "payroll_export_line_id" UUID,
    "invoice_id" UUID,
    "invoice_line_id" UUID,
    "original_minutes" INTEGER NOT NULL,
    "corrected_minutes" INTEGER NOT NULL,
    "minutes_delta" INTEGER NOT NULL,
    "original_hourly_rate" DECIMAL(12,2),
    "corrected_hourly_rate" DECIMAL(12,2),
    "amount_delta" DECIMAL(14,2) NOT NULL,
    "billing_amount_delta" DECIMAL(14,2),
    "reason" TEXT NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'recorded',
    "result_payroll_export_line_id" UUID,
    "result_billable_item_id" UUID,
    "applied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "financial_adjustments_domain" CHECK ("domain" IN ('payroll', 'billing', 'both')),
    CONSTRAINT "financial_adjustments_kind" CHECK ("kind" IN ('correction', 'reversal')),
    CONSTRAINT "financial_adjustments_status" CHECK ("status" IN ('recorded', 'applied')),
    CONSTRAINT "financial_adjustments_reason" CHECK (char_length(btrim("reason")) > 0),
    CONSTRAINT "financial_adjustments_minutes" CHECK ("original_minutes" >= 0 AND "corrected_minutes" >= 0)
);

CREATE INDEX "financial_adjustments_company_id_time_entry_id_idx" ON "financial_adjustments"("company_id", "time_entry_id");
CREATE INDEX "financial_adjustments_company_id_domain_status_idx" ON "financial_adjustments"("company_id", "domain", "status");
CREATE INDEX "financial_adjustments_company_id_payroll_export_id_idx" ON "financial_adjustments"("company_id", "payroll_export_id");
CREATE INDEX "financial_adjustments_company_id_invoice_id_idx" ON "financial_adjustments"("company_id", "invoice_id");
CREATE INDEX "financial_adjustments_company_id_created_at_idx" ON "financial_adjustments"("company_id", "created_at");

ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_time_entry_id_fkey"
  FOREIGN KEY ("time_entry_id") REFERENCES "time_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_payroll_export_id_fkey"
  FOREIGN KEY ("payroll_export_id") REFERENCES "payroll_exports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_invoice_id_fkey"
  FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_adjustments" ADD CONSTRAINT "financial_adjustments_invoice_line_id_fkey"
  FOREIGN KEY ("invoice_line_id") REFERENCES "invoice_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payroll_export_lines" ADD COLUMN "adjustment_id" UUID;
CREATE INDEX "payroll_export_lines_company_id_adjustment_id_idx" ON "payroll_export_lines"("company_id", "adjustment_id");
ALTER TABLE "payroll_export_lines" ADD CONSTRAINT "payroll_export_lines_adjustment_id_fkey"
  FOREIGN KEY ("adjustment_id") REFERENCES "financial_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "payroll_export_lines_active_export_entry_key";
CREATE UNIQUE INDEX "payroll_export_lines_active_original_export_entry_key"
  ON "payroll_export_lines"("payroll_export_id", "time_entry_id")
  WHERE "released_at" IS NULL AND "kind" = 'original';
CREATE UNIQUE INDEX "payroll_export_lines_active_adjustment_key"
  ON "payroll_export_lines"("company_id", "adjustment_id")
  WHERE "adjustment_id" IS NOT NULL AND "released_at" IS NULL;

ALTER TABLE "billable_items" ADD COLUMN "adjustment_id" UUID;
CREATE INDEX "billable_items_company_id_adjustment_id_idx" ON "billable_items"("company_id", "adjustment_id");
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_adjustment_id_fkey"
  FOREIGN KEY ("adjustment_id") REFERENCES "financial_adjustments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX "billable_items_active_time_entry_key";
CREATE UNIQUE INDEX "billable_items_active_time_entry_key"
  ON "billable_items"("company_id", "time_entry_id")
  WHERE "time_entry_id" IS NOT NULL AND "voided_at" IS NULL AND "adjustment_id" IS NULL;
CREATE UNIQUE INDEX "billable_items_active_adjustment_key"
  ON "billable_items"("company_id", "adjustment_id")
  WHERE "adjustment_id" IS NOT NULL AND "voided_at" IS NULL;
