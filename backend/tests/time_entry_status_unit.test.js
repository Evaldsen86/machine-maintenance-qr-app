const {
  computeLegacyStatus,
  fieldsFromLegacyStatus,
  technicianCanEdit,
  isRunningTimer,
} = require("../src/utils/timeEntryStatus");

describe("time entry independent statuses", () => {
  test("legacy active maps to a running timer until it is stopped", () => {
    expect(fieldsFromLegacyStatus("active")).toMatchObject({ approvalStatus: "running", status: "active" });
    expect(fieldsFromLegacyStatus("active", { endTime: new Date() })).toMatchObject({
      approvalStatus: "draft",
      status: "active",
    });
  });

  test("an invoiced entry stays payable", () => {
    const invoiced = {
      ...fieldsFromLegacyStatus("approved"),
      billingStatus: "billed",
      payrollStatus: "eligible",
    };
    expect(invoiced.payrollStatus).toBe("eligible");
    expect(computeLegacyStatus(invoiced)).toBe("invoiced");
  });

  test("technicians cannot edit submitted or approved entries", () => {
    expect(technicianCanEdit({ approvalStatus: "draft" })).toBe(true);
    expect(technicianCanEdit({ approvalStatus: "running" })).toBe(true);
    expect(technicianCanEdit({ approvalStatus: "correction_requested" })).toBe(true);
    expect(technicianCanEdit({ approvalStatus: "submitted" })).toBe(false);
    expect(technicianCanEdit({ approvalStatus: "approved" })).toBe(false);
    expect(technicianCanEdit({ status: "submitted" })).toBe(false);
  });

  test("only a timer without an end time is running", () => {
    expect(isRunningTimer({ approvalStatus: "running", endTime: null })).toBe(true);
    expect(isRunningTimer({ approvalStatus: "draft", status: "active", endTime: new Date() })).toBe(false);
  });
});
