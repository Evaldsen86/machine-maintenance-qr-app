const {
  timeAmount,
  materialAmount,
  billingStatusFromAllocations,
  isFinalizedStatus,
} = require("../src/utils/invoiceCalc");

describe("invoice calc", () => {
  test("time amount uses stored minutes and hourly sale rate", () => {
    expect(timeAmount(90, 800)).toBe(1200);
    expect(timeAmount(45, 399)).toBe(299.25);
  });

  test("material amount rounds to two decimals", () => {
    expect(materialAmount(2.5, 10.1)).toBe(25.25);
  });

  test("billing status counts only finalized allocations", () => {
    expect(
      billingStatusFromAllocations(90, [{ quantity: 90, releasedAt: null, invoiceStatus: "draft" }])
    ).toBe("unbilled");
    expect(
      billingStatusFromAllocations(90, [{ quantity: 90, releasedAt: null, invoiceStatus: "finalized" }])
    ).toBe("billed");
    expect(
      billingStatusFromAllocations(90, [{ quantity: 30, releasedAt: null, invoiceStatus: "finalized" }])
    ).toBe("partially_billed");
    expect(isFinalizedStatus("finalized")).toBe(true);
    expect(isFinalizedStatus("draft")).toBe(false);
  });
});
