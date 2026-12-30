-- Snapshot employee name and start time on payroll lines so a later rename
-- or start-time change cannot change a finalized CSV. Does not modify earlier migrations.

ALTER TABLE "payroll_export_lines" ADD COLUMN "user_name_snapshot" TEXT;
ALTER TABLE "payroll_export_lines" ADD COLUMN "start_time_snapshot" TIMESTAMP(3);

-- Existing lines, including already-finalized ones, need the values that were
-- current when this migration runs. Finalized line updates are otherwise blocked.
ALTER TABLE "payroll_export_lines" DISABLE TRIGGER payroll_export_lines_immutable;

UPDATE "payroll_export_lines" AS line
SET
  "user_name_snapshot" = usr."full_name",
  "start_time_snapshot" = entry."start_time"
FROM "users" AS usr, "time_entries" AS entry
WHERE line."user_id" = usr."id"
  AND line."time_entry_id" = entry."id"
  AND (line."user_name_snapshot" IS NULL OR line."start_time_snapshot" IS NULL);

ALTER TABLE "payroll_export_lines" ENABLE TRIGGER payroll_export_lines_immutable;
