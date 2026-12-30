-- AlterTable
ALTER TABLE "qr_codes" ADD COLUMN     "public_token" TEXT,
ADD COLUMN     "revoked_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "company_public_qr_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "public_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_public_qr_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "machine_public_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "approved_at" TIMESTAMP(3),
    "approved_by_user_id" UUID,
    "public_name" TEXT,
    "category" TEXT,
    "year" INTEGER,
    "identification_numbers" JSONB NOT NULL DEFAULT '{}',
    "specifications" JSONB NOT NULL DEFAULT '{}',
    "equipment" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "machine_public_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "machine_public_images" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "caption" TEXT,
    "mime_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "machine_public_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "company_public_qr_settings_company_id_key" ON "company_public_qr_settings"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "machine_public_profiles_machine_id_key" ON "machine_public_profiles"("machine_id");

-- CreateIndex
CREATE INDEX "machine_public_profiles_company_id_idx" ON "machine_public_profiles"("company_id");

-- CreateIndex
CREATE INDEX "machine_public_images_company_id_machine_id_idx" ON "machine_public_images"("company_id", "machine_id");

-- CreateIndex
CREATE UNIQUE INDEX "qr_codes_public_token_key" ON "qr_codes"("public_token");

-- AddForeignKey
ALTER TABLE "company_public_qr_settings" ADD CONSTRAINT "company_public_qr_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machine_public_profiles" ADD CONSTRAINT "machine_public_profiles_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machine_public_profiles" ADD CONSTRAINT "machine_public_profiles_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machine_public_images" ADD CONSTRAINT "machine_public_images_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machine_public_images" ADD CONSTRAINT "machine_public_images_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "machines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

