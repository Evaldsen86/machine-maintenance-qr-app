-- P1-10 inventory prices, stock ledger, reservations, and sale lines.
-- Does not modify 20250701120000_phase6a_init.

ALTER TABLE "inventory_parts" ADD COLUMN "quantity_reserved" DECIMAL(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "inventory_parts" ADD COLUMN "purchase_price" DECIMAL(14,2);
ALTER TABLE "inventory_parts" ADD COLUMN "unit_price" DECIMAL(14,2) NOT NULL DEFAULT 0;
ALTER TABLE "inventory_parts" ADD COLUMN "margin_percent" DECIMAL(8,2);

ALTER TABLE "inventory_parts" ADD CONSTRAINT "inventory_parts_quantity_non_negative"
  CHECK ("quantity_in_stock" >= 0);
ALTER TABLE "inventory_parts" ADD CONSTRAINT "inventory_parts_reserved_non_negative"
  CHECK ("quantity_reserved" >= 0);
ALTER TABLE "inventory_parts" ADD CONSTRAINT "inventory_parts_reserved_within_stock"
  CHECK ("quantity_reserved" <= "quantity_in_stock");

CREATE TABLE "stock_movements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "inventory_part_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "quantity_delta" DECIMAL(14,3) NOT NULL,
    "quantity_after" DECIMAL(14,3) NOT NULL,
    "unit_cost" DECIMAL(14,2),
    "source_type" TEXT,
    "source_id" TEXT,
    "note" TEXT,
    "actor_user_id" UUID,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_movements_type" CHECK ("type" IN ('receipt', 'consumption', 'return', 'adjustment', 'transfer')),
    CONSTRAINT "stock_movements_quantity_after_non_negative" CHECK ("quantity_after" >= 0)
);

CREATE INDEX "stock_movements_company_id_inventory_part_id_occurred_at_idx"
  ON "stock_movements"("company_id", "inventory_part_id", "occurred_at");
CREATE INDEX "stock_movements_company_id_occurred_at_idx"
  ON "stock_movements"("company_id", "occurred_at");

ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_inventory_part_id_fkey"
  FOREIGN KEY ("inventory_part_id") REFERENCES "inventory_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "inventory_reservations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "inventory_part_id" UUID NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "note" TEXT,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "released_at" TIMESTAMP(3),

    CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inventory_reservations_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "inventory_reservations_status" CHECK ("status" IN ('active', 'released', 'consumed'))
);

CREATE INDEX "inventory_reservations_company_id_inventory_part_id_status_idx"
  ON "inventory_reservations"("company_id", "inventory_part_id", "status");
CREATE INDEX "inventory_reservations_company_id_status_idx"
  ON "inventory_reservations"("company_id", "status");

ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_inventory_part_id_fkey"
  FOREIGN KEY ("inventory_part_id") REFERENCES "inventory_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "inventory_sale_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "inventory_part_id" UUID NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "part_name" TEXT NOT NULL,
    "part_number" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit_sale_price" DECIMAL(14,2) NOT NULL,
    "line_total" DECIMAL(14,2) NOT NULL,
    "location_snapshot" TEXT,
    "source" TEXT NOT NULL DEFAULT 'direct',
    "offer_id" TEXT,
    "actor_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_sale_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inventory_sale_lines_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "inventory_sale_lines_source" CHECK ("source" IN ('offer', 'direct'))
);

CREATE INDEX "inventory_sale_lines_company_id_occurred_at_idx"
  ON "inventory_sale_lines"("company_id", "occurred_at");
CREATE INDEX "inventory_sale_lines_company_id_inventory_part_id_idx"
  ON "inventory_sale_lines"("company_id", "inventory_part_id");

ALTER TABLE "inventory_sale_lines" ADD CONSTRAINT "inventory_sale_lines_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_sale_lines" ADD CONSTRAINT "inventory_sale_lines_inventory_part_id_fkey"
  FOREIGN KEY ("inventory_part_id") REFERENCES "inventory_parts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "inventory_sale_lines" ADD CONSTRAINT "inventory_sale_lines_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION stock_movements_reject_change()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Stock movements are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_movements_append_only
  BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW
  EXECUTE PROCEDURE stock_movements_reject_change();
