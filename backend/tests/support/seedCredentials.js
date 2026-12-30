const crypto = require("crypto");
const { execSync } = require("child_process");
const path = require("path");

const password = `t-${crypto.randomBytes(12).toString("hex")}`;

const runSeed = () =>
  execSync("node src/scripts/seed.js", {
    cwd: path.resolve(__dirname, "../.."),
    env: {
      ...process.env,
      NODE_ENV: "test",
      SEED_ADMIN_PASSWORD: password,
      SEED_LEADER_PASSWORD: password,
      SEED_TECH_PASSWORD: password,
      SEED_FINANCE_PASSWORD: password,
      SEED_RESET_PASSWORDS: "true",
    },
  });

module.exports = { password, runSeed };
