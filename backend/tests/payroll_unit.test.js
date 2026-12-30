const {
  approvedMinutesFromEntry,
  lineAmountFromSnapshot,
  entryInPeriod,
  buildTemporaryPayrollCsv,
  checksumCsv,
  sumLineMinutes,
} = require("../src/utils/payrollCalc");

describe("payroll calculation helpers", () => {
  test("approved minutes come from the stored duration, not a recalculation", () => {
    const entry = {
      durationMinutes: 90,
      startTime: "2026-06-15T08:00:00.000Z",
      endTime: "2026-06-15T12:00:00.000Z",
    };
    expect(approvedMinutesFromEntry(entry)).toBe(90);
  });

  test("missing stored minutes are rejected", () => {
    expect(approvedMinutesFromEntry({ startTime: "2026-06-15T08:00:00.000Z", endTime: "2026-06-15T09:00:00.000Z" })).toBeNull();
  });

  test("line amount uses the stored cost snapshot", () => {
    expect(lineAmountFromSnapshot(90, 240)).toBe(360);
    expect(lineAmountFromSnapshot(45, 245)).toBe(183.75);
  });

  test("period membership uses the company timezone date of startTime", () => {
    const entry = { startTime: "2026-06-15T22:30:00.000Z" };
    expect(entryInPeriod(entry, "2026-06-16", "2026-06-16", "Europe/Copenhagen")).toBe(true);
    expect(entryInPeriod(entry, "2026-06-15", "2026-06-15", "UTC")).toBe(true);
  });

  test("temporary CSV contains approved minutes and the stored snapshot only", () => {
    const csv = buildTemporaryPayrollCsv([
      {
        timeEntryId: "entry-1",
        userId: "user-1",
        userName: "Fiktiv Tekniker",
        startTime: "2026-06-15T08:00:00.000Z",
        minutes: 90,
        hourlyRate: 245,
        lineAmount: 367.5,
      },
    ]);
    expect(csv).toContain("approved_minutes");
    expect(csv).toContain("cost_rate_snapshot");
    expect(csv).toContain("90");
    expect(csv).toContain("245");
    expect(csv).not.toMatch(/overtime|tax|allowance/i);
    expect(sumLineMinutes([{ minutes: 90 }, { minutes: 30 }])).toBe(120);
    expect(checksumCsv(csv)).toHaveLength(64);
  });
});
