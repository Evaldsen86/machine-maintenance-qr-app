-- P1-8 effective-dated employee cost rates and customer/work-order sales rates.
-- Does not modify 20250701120000_phase6a_init.

CREATE TYPE "RateKind" AS ENUM ('cost', 'sale');

CREATE TABLE "rate_cards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "kind" "RateKind" NOT NULL,
    "user_id" UUID,
    "customer_id" UUID,
    "work_order_id" UUID,
    "hourly_rate" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'DKK',
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_to" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "rate_cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "rate_cards_hourly_rate_non_negative" CHECK ("hourly_rate" >= 0),
    CONSTRAINT "rate_cards_valid_range" CHECK ("valid_to" IS NULL OR "valid_to" > "valid_from"),
    CONSTRAINT "rate_cards_kind_subject" CHECK (
      (
        "kind" = 'cost'
        AND "user_id" IS NOT NULL
        AND "customer_id" IS NULL
        AND "work_order_id" IS NULL
      )
      OR (
        "kind" = 'sale'
        AND "user_id" IS NULL
        AND (
          ("customer_id" IS NOT NULL AND "work_order_id" IS NULL)
          OR ("customer_id" IS NULL AND "work_order_id" IS NOT NULL)
        )
      )
    )
);

CREATE INDEX "rate_cards_company_id_kind_user_id_idx" ON "rate_cards"("company_id", "kind", "user_id");
CREATE INDEX "rate_cards_company_id_kind_customer_id_idx" ON "rate_cards"("company_id", "kind", "customer_id");
CREATE INDEX "rate_cards_company_id_kind_work_order_id_idx" ON "rate_cards"("company_id", "kind", "work_order_id");
CREATE INDEX "rate_cards_company_id_valid_from_idx" ON "rate_cards"("company_id", "valid_from");
CREATE INDEX "rate_cards_company_id_deleted_at_idx" ON "rate_cards"("company_id", "deleted_at");

ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "rate_cards" ADD CONSTRAINT "rate_cards_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
