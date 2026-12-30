-- P1-9 payroll periods, draft/finalize, and global original-line reservation.
-- Does not modify 20250701120000_phase6a_init.

CREATE TABLE "payroll_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "payroll_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_periods_range" CHECK ("period_end" >= "period_start"),
    CONSTRAINT "payroll_periods_status" CHECK ("status" IN ('open', 'closed'))
);

CREATE INDEX "payroll_periods_company_id_period_start_period_end_idx" ON "payroll_periods"("company_id", "period_start", "period_end");
CREATE INDEX "payroll_periods_company_id_status_idx" ON "payroll_periods"("company_id", "status");
CREATE INDEX "payroll_periods_company_id_deleted_at_idx" ON "payroll_periods"("company_id", "deleted_at");

ALTER TABLE "payroll_periods" ADD CONSTRAINT "payroll_periods_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payroll_exports" ADD COLUMN "payroll_period_id" UUID;
ALTER TABLE "payroll_exports" ADD COLUMN "finalized_at" TIMESTAMP(3);
ALTER TABLE "payroll_exports" ADD COLUMN "file_checksum" TEXT;

CREATE INDEX "payroll_exports_company_id_payroll_period_id_idx" ON "payroll_exports"("company_id", "payroll_period_id");

ALTER TABLE "payroll_exports" ADD CONSTRAINT "payroll_exports_payroll_period_id_fkey" FOREIGN KEY ("payroll_period_id") REFERENCES "payroll_periods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payroll_export_lines" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'original';
ALTER TABLE "payroll_export_lines" ADD COLUMN "released_at" TIMESTAMP(3);
ALTER TABLE "payroll_export_lines" ADD COLUMN "released_by_user_id" UUID;

ALTER TABLE "payroll_export_lines" ADD CONSTRAINT "payroll_export_lines_kind" CHECK ("kind" IN ('original', 'adjustment'));

DROP INDEX "payroll_export_lines_payroll_export_id_time_entry_id_key";

CREATE UNIQUE INDEX "payroll_export_lines_active_export_entry_key"
  ON "payroll_export_lines"("payroll_export_id", "time_entry_id")
  WHERE "released_at" IS NULL;

-- One approved entry can appear on only one active original line in the company.
CREATE UNIQUE INDEX "payroll_export_lines_active_original_entry_key"
  ON "payroll_export_lines"("company_id", "time_entry_id")
  WHERE "kind" = 'original' AND "released_at" IS NULL;

CREATE INDEX "payroll_export_lines_company_id_released_at_idx" ON "payroll_export_lines"("company_id", "released_at");

CREATE OR REPLACE FUNCTION payroll_reject_finalized_export_change()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('finalized', 'sent') THEN
      RAISE EXCEPTION 'Finalized payroll exports are immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('finalized', 'sent') THEN
    RAISE EXCEPTION 'Finalized payroll exports are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payroll_exports_immutable
  BEFORE UPDATE OR DELETE ON "payroll_exports"
  FOR EACH ROW
  EXECUTE PROCEDURE payroll_reject_finalized_export_change();

CREATE OR REPLACE FUNCTION payroll_reject_finalized_line_change()
RETURNS trigger AS $$
DECLARE
  export_status "PayrollExportStatus";
  export_id UUID;
BEGIN
  export_id := COALESCE(NEW.payroll_export_id, OLD.payroll_export_id);
  SELECT status INTO export_status FROM "payroll_exports" WHERE id = export_id;
  IF export_status IN ('finalized', 'sent') THEN
    RAISE EXCEPTION 'Finalized payroll export lines are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payroll_export_lines_immutable
  BEFORE UPDATE OR DELETE ON "payroll_export_lines"
  FOR EACH ROW
  EXECUTE PROCEDURE payroll_reject_finalized_line_change();
