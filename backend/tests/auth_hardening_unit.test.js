const { spawnSync } = require("child_process");
const path = require("path");
const { assertProductionSecrets, requireSeedPassword } = require("../src/config/security");

const strongJwt = "a9f3c1e7b2d4f6a8c0e2b4d6f8a1c3e5";
const productionEnv = {
  NODE_ENV: "production",
  JWT_SECRET: strongJwt,
  APP_PUBLIC_URL: "https://app.test",
};

describe("auth hardening secrets", () => {
  test("production refuses placeholder JWT and job secrets", () => {
    expect(() => assertProductionSecrets(productionEnv)).not.toThrow();
    expect(() =>
      assertProductionSecrets({ ...productionEnv, JWT_SECRET: "change-me-long-random-string-0123456789" })
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      assertProductionSecrets({ ...productionEnv, EMAIL_JOB_SECRET: "change-me-email-job-secret" })
    ).toThrow(/EMAIL_JOB_SECRET/);
  });

  test("seed refuses missing, short and placeholder passwords", () => {
    expect(() => requireSeedPassword({}, "SEED_ADMIN_PASSWORD")).toThrow(/SEED_ADMIN_PASSWORD/);
    expect(() => requireSeedPassword({ SEED_PASSWORD: "short" }, "SEED_ADMIN_PASSWORD")).toThrow();
    expect(() => requireSeedPassword({ SEED_PASSWORD: "ChangeMe123456" }, "SEED_ADMIN_PASSWORD")).toThrow();
    expect(requireSeedPassword({ SEED_ADMIN_PASSWORD: "a-long-test-value" }, "SEED_ADMIN_PASSWORD")).toBe(
      "a-long-test-value"
    );
  });

  test("production seed refuses password reset and does not print secrets", () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, "../src/scripts/seed.js")], {
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: process.env.DATABASE_URL || "postgresql://maskiina:unused@127.0.0.1:5432/unused",
        JWT_SECRET: strongJwt,
        APP_PUBLIC_URL: "https://app.test",
        SEED_RESET_PASSWORDS: "true",
        SEED_ADMIN_PASSWORD: "a-long-test-value",
      },
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    const output = `${result.stdout}\n${result.stderr}`;
    expect(output).toMatch(/SEED_RESET_PASSWORDS is not allowed in production/);
    expect(output).not.toMatch(/a-long-test-value/);
  });

  test("production startup refuses a placeholder JWT secret", () => {
    const result = spawnSync(
      process.execPath,
      ["-e", "require('./src/config/env')"],
      {
        cwd: path.join(__dirname, ".."),
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_URL: "postgresql://maskiina:unused@127.0.0.1:5432/unused",
          JWT_SECRET: "change-me-long-random-string-0123456789",
          APP_PUBLIC_URL: "https://app.test",
        },
        encoding: "utf8",
      }
    );
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toMatch(/JWT_SECRET/);
  });
});
