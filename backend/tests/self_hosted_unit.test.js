const { spawnSync } = require("child_process");
const path = require("path");

test("compose migrate refuses a remote database host", () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, "../src/scripts/migrateCompose.js")], {
    env: {
      ...process.env,
      DATABASE_URL: "postgresql://maskiina:secret@db.example.com:5432/maskiina",
    },
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/Refusing to migrate/);
  expect(result.stderr).not.toMatch(/secret/);
});

test("compose migrate requires DATABASE_URL", () => {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const result = spawnSync(process.execPath, [path.join(__dirname, "../src/scripts/migrateCompose.js")], {
    env,
    encoding: "utf8",
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/DATABASE_URL is required/);
});
