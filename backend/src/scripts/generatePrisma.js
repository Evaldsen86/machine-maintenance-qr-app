// Generate the Prisma client with the backend npm install.
// The schema lives in ../database/prisma, so Prisma infers the repository root
// as the project. That root has bun.lockb, and a backend-only install then tries
// `bun add`, which fails on machines and CI runners that only have Node/npm.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const backendRoot = path.resolve(__dirname, "../..");
const schemaSrc = path.resolve(backendRoot, "../database/prisma/schema.prisma");
const prismaCli = path.join(backendRoot, "node_modules", "prisma", "build", "index.js");

if (!fs.existsSync(prismaCli)) {
  console.error("Prisma CLI is missing. Run npm ci in backend first.");
  process.exit(1);
}

// Keep the temporary schema under backend so Prisma treats this npm project as the root.
const tmp = fs.mkdtempSync(path.join(backendRoot, "node_modules", ".maskiina-prisma-schema-"));
try {
  fs.copyFileSync(schemaSrc, path.join(tmp, "schema.prisma"));
  const result = spawnSync(process.execPath, [prismaCli, "generate", "--schema", path.join(tmp, "schema.prisma")], {
    cwd: backendRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const src = path.join(backendRoot, "..", "node_modules", ".prisma");
const dest = path.join(backendRoot, "node_modules", ".prisma");
if (fs.existsSync(src)) {
  fs.cpSync(src, dest, { recursive: true });
  console.log("Synced .prisma client into backend/node_modules");
}
