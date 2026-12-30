#!/usr/bin/env node
// CI helper: skipped or missing database tests must fail the build.
const fs = require("fs");
const path = require("path");

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/assertNoSkippedTests.js <jest-json-report>");
  process.exit(1);
}

const reportPath = path.resolve(file);
if (!fs.existsSync(reportPath)) {
  console.error("Jest report was not written; database tests did not run.");
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
const pending = Number(report.numPendingTests || 0);
const todo = Number(report.numTodoTests || 0);
const failed = Number(report.numFailedTests || 0);
const passed = Number(report.numPassedTests || 0);

if (!report.success || failed > 0) {
  console.error(`Database tests failed: ${failed} failed, ${passed} passed.`);
  process.exit(1);
}

if (pending > 0 || todo > 0) {
  console.error(`Database tests were skipped: ${pending} pending, ${todo} todo.`);
  process.exit(1);
}

if (passed < 1) {
  console.error("No database tests ran.");
  process.exit(1);
}

console.log(`Database tests ran without skips: ${passed} passed.`);
