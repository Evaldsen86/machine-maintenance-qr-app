-- Exact sale-to-movement identity for invoicing.
-- Does not rewrite 20261231030000_invoicing or earlier migrations.

ALTER TABLE "inventory_sale_lines" ADD COLUMN "stock_movement_id" UUID;

CREATE UNIQUE INDEX "inventory_sale_lines_stock_movement_id_key"
  ON "inventory_sale_lines"("stock_movement_id");

ALTER TABLE "inventory_sale_lines"
  ADD CONSTRAINT "inventory_sale_lines_stock_movement_id_fkey"
  FOREIGN KEY ("stock_movement_id") REFERENCES "stock_movements"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Link a historical sale only when exactly one unused consumption movement
-- matches the same company, part, quantity, and a five-second window,
-- and that movement is not a candidate for any other unlinked sale.
WITH candidates AS (
  SELECT
    sale.id AS sale_id,
    movement.id AS movement_id
  FROM "inventory_sale_lines" sale
  JOIN "stock_movements" movement
    ON movement.company_id = sale.company_id
   AND movement.inventory_part_id = sale.inventory_part_id
   AND movement.type = 'consumption'
   AND movement.source_type IN ('direct', 'offer')
   AND ABS(movement.quantity_delta) = sale.quantity
   AND movement.occurred_at BETWEEN sale.occurred_at - INTERVAL '5 seconds'
                               AND sale.occurred_at + INTERVAL '5 seconds'
  WHERE sale.stock_movement_id IS NULL
),
sale_counts AS (
  SELECT sale_id, COUNT(*) AS movement_count
  FROM candidates
  GROUP BY sale_id
),
movement_counts AS (
  SELECT movement_id, COUNT(*) AS sale_count
  FROM candidates
  GROUP BY movement_id
)
UPDATE "inventory_sale_lines" sale
SET "stock_movement_id" = candidates.movement_id
FROM candidates
JOIN sale_counts ON sale_counts.sale_id = candidates.sale_id
JOIN movement_counts ON movement_counts.movement_id = candidates.movement_id
WHERE sale.id = candidates.sale_id
  AND sale_counts.movement_count = 1
  AND movement_counts.sale_count = 1;
