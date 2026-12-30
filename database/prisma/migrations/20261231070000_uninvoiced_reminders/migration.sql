-- P1-15 delay reasons and once-only uninvoiced reminders.
-- Does not modify earlier applied migrations.

CREATE TABLE "uninvoiced_delays" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "actor_user_id" UUID NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uninvoiced_delays_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "uninvoiced_delays_source_kind" CHECK ("source_kind" IN ('billable_item', 'sale_line')),
    CONSTRAINT "uninvoiced_delays_reason" CHECK ("reason" IN ('missing_hours', 'awaiting_customer_po', 'dispute', 'missing_parts_price', 'other'))
);

CREATE INDEX "uninvoiced_delays_company_id_source_kind_source_id_recorded_at_idx"
  ON "uninvoiced_delays"("company_id", "source_kind", "source_id", "recorded_at");

ALTER TABLE "uninvoiced_delays"
  ADD CONSTRAINT "uninvoiced_delays_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "uninvoiced_delays"
  ADD CONSTRAINT "uninvoiced_delays_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "uninvoiced_reminders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "threshold_days" INTEGER NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uninvoiced_reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "uninvoiced_reminders_source_kind" CHECK ("source_kind" IN ('billable_item', 'sale_line')),
    CONSTRAINT "uninvoiced_reminders_threshold" CHECK ("threshold_days" IN (3, 7, 14))
);

CREATE UNIQUE INDEX "uninvoiced_reminders_once_key"
  ON "uninvoiced_reminders"("company_id", "source_kind", "source_id", "threshold_days");

CREATE INDEX "uninvoiced_reminders_company_id_source_id_idx"
  ON "uninvoiced_reminders"("company_id", "source_id");

ALTER TABLE "uninvoiced_reminders"
  ADD CONSTRAINT "uninvoiced_reminders_company_id_fkey"
  FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
