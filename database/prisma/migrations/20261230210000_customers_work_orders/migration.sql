-- P1-5 customers, projects, work orders and task links.
-- Does not modify 20250701120000_phase6a_init.

CREATE TYPE "BillingMode" AS ENUM ('time_and_material', 'fixed_price', 'non_billable');

ALTER TABLE "customers" ADD COLUMN "registration_no" TEXT;
ALTER TABLE "customers" ADD COLUMN "address_line_1" TEXT;
ALTER TABLE "customers" ADD COLUMN "address_line_2" TEXT;
ALTER TABLE "customers" ADD COLUMN "city" TEXT;
ALTER TABLE "customers" ADD COLUMN "postal_code" TEXT;
ALTER TABLE "customers" ADD COLUMN "country" TEXT;

CREATE TABLE "number_sequences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "next_value" INTEGER NOT NULL DEFAULT 1,
    "padding" INTEGER NOT NULL DEFAULT 4,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "number_sequences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "number_sequences_company_id_scope_key" ON "number_sequences"("company_id", "scope");

ALTER TABLE "number_sequences" ADD CONSTRAINT "number_sequences_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "projects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "manager_user_id" UUID NOT NULL,
    "offer_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'open',
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "projects_company_id_number_key" ON "projects"("company_id", "number");
CREATE INDEX "projects_company_id_customer_id_idx" ON "projects"("company_id", "customer_id");
CREATE INDEX "projects_company_id_manager_user_id_idx" ON "projects"("company_id", "manager_user_id");
CREATE INDEX "projects_company_id_status_idx" ON "projects"("company_id", "status");
CREATE INDEX "projects_company_id_deleted_at_idx" ON "projects"("company_id", "deleted_at");

ALTER TABLE "projects" ADD CONSTRAINT "projects_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_manager_user_id_fkey" FOREIGN KEY ("manager_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "work_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "project_id" UUID,
    "customer_id" UUID,
    "machine_id" UUID,
    "offer_id" UUID,
    "responsible_user_id" UUID NOT NULL,
    "billing_mode" "BillingMode" NOT NULL DEFAULT 'time_and_material',
    "status" TEXT NOT NULL DEFAULT 'open',
    "completed_at" TIMESTAMP(3),
    "approved_at" TIMESTAMP(3),
    "approved_by_user_id" UUID,
    "billing_hold_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "work_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "work_orders_billable_customer" CHECK ("billing_mode" = 'non_billable' OR "customer_id" IS NOT NULL),
    CONSTRAINT "work_orders_completed_at" CHECK ("status" <> 'completed' OR "completed_at" IS NOT NULL)
);

CREATE UNIQUE INDEX "work_orders_company_id_number_key" ON "work_orders"("company_id", "number");
CREATE INDEX "work_orders_company_id_customer_id_idx" ON "work_orders"("company_id", "customer_id");
CREATE INDEX "work_orders_company_id_project_id_idx" ON "work_orders"("company_id", "project_id");
CREATE INDEX "work_orders_company_id_machine_id_idx" ON "work_orders"("company_id", "machine_id");
CREATE INDEX "work_orders_company_id_status_idx" ON "work_orders"("company_id", "status");
CREATE INDEX "work_orders_company_id_deleted_at_idx" ON "work_orders"("company_id", "deleted_at");

ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_responsible_user_id_fkey" FOREIGN KEY ("responsible_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "offers" ADD COLUMN "customer_id" UUID;
CREATE INDEX "offers_company_id_customer_id_idx" ON "offers"("company_id", "customer_id");
ALTER TABLE "offers" ADD CONSTRAINT "offers_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "projects" ADD CONSTRAINT "projects_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_offer_id_fkey" FOREIGN KEY ("offer_id") REFERENCES "offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "tasks" ADD COLUMN "work_order_id" UUID;
CREATE INDEX "tasks_company_id_work_order_id_idx" ON "tasks"("company_id", "work_order_id");
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "time_entries" ADD COLUMN "work_order_id" UUID;
CREATE INDEX "time_entries_company_id_work_order_id_idx" ON "time_entries"("company_id", "work_order_id");
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
