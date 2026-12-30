-- P1-11 traceable invoicing core.
-- Does not modify 20250701120000_phase6a_init or earlier phase migrations.

ALTER TYPE "InvoiceStatus" ADD VALUE IF NOT EXISTS 'pending_approval';
ALTER TYPE "InvoiceStatus" ADD VALUE IF NOT EXISTS 'finalized';

ALTER TABLE "invoices" ALTER COLUMN "invoice_number" DROP NOT NULL;
ALTER TABLE "invoices" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'invoice';
ALTER TABLE "invoices" ADD COLUMN "credits_invoice_id" UUID;
ALTER TABLE "invoices" ADD COLUMN "customer_snapshot" JSONB;
ALTER TABLE "invoices" ADD COLUMN "seller_snapshot" JSONB;
ALTER TABLE "invoices" ADD COLUMN "submitted_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "approved_by_user_id" UUID;
ALTER TABLE "invoices" ADD COLUMN "approved_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "finalized_by_user_id" UUID;
ALTER TABLE "invoices" ADD COLUMN "finalized_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "sent_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "paid_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "archived_at" TIMESTAMP(3);
ALTER TABLE "invoices" ADD COLUMN "external_system" TEXT;
ALTER TABLE "invoices" ADD COLUMN "external_id" TEXT;
ALTER TABLE "invoices" ADD COLUMN "sync_status" TEXT;

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_kind" CHECK ("kind" IN ('invoice', 'credit_note'));
CREATE INDEX "invoices_company_id_credits_invoice_id_idx" ON "invoices"("company_id", "credits_invoice_id");

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_credits_invoice_id_fkey"
  FOREIGN KEY ("credits_invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_approved_by_user_id_fkey"
  FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_finalized_by_user_id_fkey"
  FOREIGN KEY ("finalized_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "billable_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "source_type" TEXT NOT NULL,
    "time_entry_id" UUID,
    "time_entry_part_id" UUID,
    "stock_movement_id" UUID,
    "customer_id" UUID NOT NULL,
    "work_order_id" UUID,
    "project_id" UUID,
    "machine_id" UUID,
    "task_id" UUID,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "unit_cost" DECIMAL(14,2),
    "amount" DECIMAL(14,2) NOT NULL,
    "discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'DKK',
    "allow_partial" BOOLEAN NOT NULL DEFAULT false,
    "approved_at" TIMESTAMP(3),
    "written_off_at" TIMESTAMP(3),
    "voided_at" TIMESTAMP(3),
    "description" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billable_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billable_items_source_type" CHECK ("source_type" IN ('time', 'material', 'other')),
    CONSTRAINT "billable_items_one_source" CHECK (
      (("time_entry_id" IS NOT NULL)::int + ("time_entry_part_id" IS NOT NULL)::int + ("stock_movement_id" IS NOT NULL)::int) = 1
    ),
    CONSTRAINT "billable_items_quantity_positive" CHECK ("quantity" > 0)
);

CREATE INDEX "billable_items_company_id_customer_id_idx" ON "billable_items"("company_id", "customer_id");
CREATE INDEX "billable_items_company_id_time_entry_id_idx" ON "billable_items"("company_id", "time_entry_id");
CREATE INDEX "billable_items_company_id_time_entry_part_id_idx" ON "billable_items"("company_id", "time_entry_part_id");
CREATE INDEX "billable_items_company_id_stock_movement_id_idx" ON "billable_items"("company_id", "stock_movement_id");
CREATE INDEX "billable_items_company_id_work_order_id_idx" ON "billable_items"("company_id", "work_order_id");

CREATE UNIQUE INDEX "billable_items_active_time_entry_key"
  ON "billable_items"("company_id", "time_entry_id")
  WHERE "time_entry_id" IS NOT NULL AND "voided_at" IS NULL;
CREATE UNIQUE INDEX "billable_items_active_time_entry_part_key"
  ON "billable_items"("company_id", "time_entry_part_id")
  WHERE "time_entry_part_id" IS NOT NULL AND "voided_at" IS NULL;
CREATE UNIQUE INDEX "billable_items_active_stock_movement_key"
  ON "billable_items"("company_id", "stock_movement_id")
  WHERE "stock_movement_id" IS NOT NULL AND "voided_at" IS NULL;

ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_time_entry_id_fkey"
  FOREIGN KEY ("time_entry_id") REFERENCES "time_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_time_entry_part_id_fkey"
  FOREIGN KEY ("time_entry_part_id") REFERENCES "time_entry_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_stock_movement_id_fkey"
  FOREIGN KEY ("stock_movement_id") REFERENCES "stock_movements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billable_items" ADD CONSTRAINT "billable_items_work_order_id_fkey"
  FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "invoice_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "work_order_id" UUID,
    "project_id" UUID,
    "machine_id" UUID,
    "credits_invoice_line_id" UUID,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "discount_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(8,4) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(14,2) NOT NULL,
    "display_snapshot" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "invoice_lines_company_id_invoice_id_line_number_key"
  ON "invoice_lines"("company_id", "invoice_id", "line_number");
CREATE INDEX "invoice_lines_company_id_invoice_id_idx" ON "invoice_lines"("company_id", "invoice_id");

ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_fkey"
  FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_work_order_id_fkey"
  FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_credits_invoice_line_id_fkey"
  FOREIGN KEY ("credits_invoice_line_id") REFERENCES "invoice_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "billing_allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "billable_item_id" UUID NOT NULL,
    "invoice_line_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "exclusive" BOOLEAN NOT NULL DEFAULT true,
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "billing_allocations_quantity_positive" CHECK ("quantity" > 0)
);

CREATE INDEX "billing_allocations_company_id_billable_item_id_idx"
  ON "billing_allocations"("company_id", "billable_item_id");
CREATE INDEX "billing_allocations_company_id_invoice_line_id_idx"
  ON "billing_allocations"("company_id", "invoice_line_id");
CREATE INDEX "billing_allocations_company_id_released_at_idx"
  ON "billing_allocations"("company_id", "released_at");

CREATE UNIQUE INDEX "billing_allocations_active_exclusive_item_key"
  ON "billing_allocations"("billable_item_id")
  WHERE "released_at" IS NULL AND "exclusive" = true;

ALTER TABLE "billing_allocations" ADD CONSTRAINT "billing_allocations_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing_allocations" ADD CONSTRAINT "billing_allocations_billable_item_id_fkey"
  FOREIGN KEY ("billable_item_id") REFERENCES "billable_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing_allocations" ADD CONSTRAINT "billing_allocations_invoice_line_id_fkey"
  FOREIGN KEY ("invoice_line_id") REFERENCES "invoice_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION invoice_reject_finalized_change()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('finalized', 'sent', 'paid') THEN
      RAISE EXCEPTION 'Finalized invoices are immutable';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('finalized', 'sent', 'paid') THEN
    RAISE EXCEPTION 'Finalized invoices are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER invoices_immutable
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW
  EXECUTE PROCEDURE invoice_reject_finalized_change();

CREATE OR REPLACE FUNCTION invoice_reject_finalized_line_change()
RETURNS trigger AS $$
DECLARE
  invoice_status "InvoiceStatus";
  invoice_id UUID;
BEGIN
  invoice_id := COALESCE(NEW.invoice_id, OLD.invoice_id);
  SELECT status INTO invoice_status FROM "invoices" WHERE id = invoice_id;
  IF invoice_status IN ('finalized', 'sent', 'paid') THEN
    RAISE EXCEPTION 'Finalized invoice lines are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER invoice_lines_immutable
  BEFORE UPDATE OR DELETE ON "invoice_lines"
  FOR EACH ROW
  EXECUTE PROCEDURE invoice_reject_finalized_line_change();
