const {
  ageDays,
  ageBucket,
  dueReminderDays,
  uninvoicedReminderKey,
} = require("../src/utils/uninvoicedAge");

describe("uninvoiced age buckets and reminder keys", () => {
  const approvedAt = new Date("2026-06-01T12:00:00.000Z");

  test("age buckets follow the 3/7/14 day thresholds", () => {
    expect(ageDays(approvedAt, new Date("2026-06-01T18:00:00.000Z"))).toBe(0);
    expect(ageBucket(0)).toBe("0_2");
    expect(ageBucket(2)).toBe("0_2");
    expect(ageDays(approvedAt, new Date("2026-06-04T12:00:00.000Z"))).toBe(3);
    expect(ageBucket(3)).toBe("3_6");
    expect(ageBucket(6)).toBe("3_6");
    expect(ageDays(approvedAt, new Date("2026-06-08T12:00:00.000Z"))).toBe(7);
    expect(ageBucket(7)).toBe("7_13");
    expect(ageBucket(13)).toBe("7_13");
    expect(ageDays(approvedAt, new Date("2026-06-15T12:00:00.000Z"))).toBe(14);
    expect(ageBucket(14)).toBe("14_plus");
    expect(ageBucket(30)).toBe("14_plus");
  });

  test("due reminder days are 3, 7 and 14 and stay empty before day 3", () => {
    expect(dueReminderDays(2)).toEqual([]);
    expect(dueReminderDays(3)).toEqual([3]);
    expect(dueReminderDays(7)).toEqual([3, 7]);
    expect(dueReminderDays(14)).toEqual([3, 7, 14]);
  });

  test("the once-only reminder key is stable per company, source and threshold", () => {
    const key = uninvoicedReminderKey({
      companyId: "11111111-1111-1111-1111-111111111111",
      sourceKind: "billable_item",
      sourceId: "22222222-2222-2222-2222-222222222222",
      thresholdDays: 7,
    });
    expect(key).toBe(
      "uninvoiced-reminder:11111111-1111-1111-1111-111111111111:billable_item:22222222-2222-2222-2222-222222222222:7"
    );
    expect(
      uninvoicedReminderKey({
        companyId: "11111111-1111-1111-1111-111111111111",
        sourceKind: "billable_item",
        sourceId: "22222222-2222-2222-2222-222222222222",
        thresholdDays: 7,
      })
    ).toBe(key);
    expect(
      uninvoicedReminderKey({
        companyId: "11111111-1111-1111-1111-111111111111",
        sourceKind: "billable_item",
        sourceId: "22222222-2222-2222-2222-222222222222",
        thresholdDays: 14,
      })
    ).not.toBe(key);
  });
});
