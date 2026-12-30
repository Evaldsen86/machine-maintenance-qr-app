-- Separate billing baseline for combined adjustments.
-- Does not modify earlier applied migrations.

ALTER TABLE "financial_adjustments" ADD COLUMN "billing_original_minutes" INTEGER;
ALTER TABLE "financial_adjustments" ADD COLUMN "billing_minutes_delta" INTEGER;
