const { parseDanishNumber, parseDanishNumberOrZero } = require("../src/utils/danishNumber");
const { capabilitiesFor } = require("../src/utils/accessControl");

describe("Danish inventory numbers", () => {
  test("parses comma decimals and thousand separators", () => {
    expect(parseDanishNumber("12,5")).toBe(12.5);
    expect(parseDanishNumber("1.234,50")).toBe(1234.5);
    expect(parseDanishNumber("12.5")).toBe(12.5);
    expect(parseDanishNumberOrZero("")).toBe(0);
  });

  test("rejects empty or invalid values", () => {
    expect(parseDanishNumber("abc")).toBeNull();
    expect(parseDanishNumber(null)).toBeNull();
  });
});

describe("inventory capabilities", () => {
  test("technicians can read stock but not cost prices", () => {
    const caps = capabilitiesFor({ roles: ["technician"], isCompanyAdmin: false, permissions: [] });
    expect(caps.readInventory).toBe(true);
    expect(caps.consumeInventory).toBe(true);
    expect(caps.manageInventory).toBe(false);
    expect(caps.readInventoryCost).toBe(false);
  });

  test("finance and admin can see cost prices", () => {
    expect(capabilitiesFor({ roles: ["finance"], isCompanyAdmin: false }).readInventoryCost).toBe(true);
    expect(capabilitiesFor({ roles: [], isCompanyAdmin: true }).manageInventory).toBe(true);
  });
});
