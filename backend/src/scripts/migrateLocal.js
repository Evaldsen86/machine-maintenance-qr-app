// Local development only: applies migrations from a temporary copy without the
// UTF-8 BOM in the initial migration (see docs/DEVELOPER_HANDOVER.md §3).
// The committed migration files are not changed. Remove once P0-2 is done.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const host = new URL(process.env.DATABASE_URL || "postgresql://invalid").hostname;
if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "[::1]"].includes(host)) {
  console.error("prisma:migrate:local only runs against a local development database.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maskiina-prisma-"));
try {
  fs.cpSync(path.resolve(__dirname, "../../../database/prisma"), tmp, { recursive: true });
  const migrations = path.join(tmp, "migrations");
  for (const dir of fs.readdirSync(migrations)) {
    const file = path.join(migrations, dir, "migration.sql");
    if (fs.existsSync(file)) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  }
  const cli = require.resolve("prisma/build/index.js");
  const result = spawnSync(process.execPath, [cli, "migrate", "deploy", "--schema", path.join(tmp, "schema.prisma")], { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
