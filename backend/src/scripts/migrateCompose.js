// Applies Prisma migrations without rewriting the committed files.
// The initial migration still has a UTF-8 BOM (P0-2). This script copies the
// Prisma folder to a temporary directory, strips the BOM from the copies, and
// runs `prisma migrate deploy` against that copy.
//
// Allowed only against local or Compose database hosts so it cannot be pointed
// at a remote production database by accident.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "postgres"]);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

let host;
try {
  host = new URL(databaseUrl).hostname;
} catch {
  console.error("DATABASE_URL is not a valid URL.");
  process.exit(1);
}

if (!ALLOWED_HOSTS.has(host)) {
  console.error("Refusing to migrate a database that is not local or the Compose postgres service.");
  process.exit(1);
}

const schemaDir = path.resolve(__dirname, "../../../database/prisma");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maskiina-prisma-"));

const stripBom = (file) => {
  const buf = fs.readFileSync(file);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    fs.writeFileSync(file, buf.subarray(3));
  }
};

try {
  fs.cpSync(schemaDir, tmp, { recursive: true });
  const migrations = path.join(tmp, "migrations");
  for (const dir of fs.readdirSync(migrations)) {
    const file = path.join(migrations, dir, "migration.sql");
    if (fs.existsSync(file)) stripBom(file);
  }
  const cli = require.resolve("prisma/build/index.js");
  const result = spawnSync(
    process.execPath,
    [cli, "migrate", "deploy", "--schema", path.join(tmp, "schema.prisma")],
    { stdio: "inherit", env: process.env }
  );
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
