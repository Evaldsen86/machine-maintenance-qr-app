-- CreateTable
CREATE TABLE "machine_equipment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "brand" TEXT,
    "model" TEXT NOT NULL,
    "serial_number" TEXT,
    "year" TEXT,
    "next_service_date" TEXT,
    "last_service_date" TEXT,
    "specifications" JSONB,
    "images" JSONB,
    "models_3d" JSONB,
    "manuals" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "installed_on" TIMESTAMP(3),
    "removed_on" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "machine_equipment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "machine_equipment_company_id_machine_id_idx" ON "machine_equipment"("company_id", "machine_id");

-- CreateIndex
CREATE INDEX "machine_equipment_company_id_deleted_at_idx" ON "machine_equipment"("company_id", "deleted_at");

-- AddForeignKey
ALTER TABLE "machine_equipment" ADD CONSTRAINT "machine_equipment_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machine_equipment" ADD CONSTRAINT "machine_equipment_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
