const { parseDurationMs } = require("../src/utils/duration");
const { readCookie, refreshCookie, sessionHintCookie } = require("../src/utils/cookies");
const { hashToken } = require("../src/services/sessionService");
const { capabilitiesFor } = require("../src/utils/accessControl");
const { loginBodySchema, changePasswordBodySchema } = require("../src/validators/authSchemas");

describe("session helpers", () => {
  test("parses token lifetimes", () => {
    expect(parseDurationMs("15m", 1)).toBe(900_000);
    expect(parseDurationMs("14d", 1)).toBe(14 * 86_400_000);
    expect(parseDurationMs("nope", 42)).toBe(42);
  });

  test("hashes refresh tokens without storing the raw value", () => {
    const hash = hashToken("refresh-token-value");
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain("refresh-token-value");
    expect(hashToken("refresh-token-value")).toBe(hash);
  });

  test("reads and writes the HttpOnly refresh cookie", () => {
    expect(readCookie("a=1; maskiina_refresh=abc%2F123; b=2", "maskiina_refresh")).toBe("abc/123");
    const header = refreshCookie({ name: "maskiina_refresh", value: "tok", maxAgeSec: 60, secure: true });
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
    expect(header).toContain("Path=/api/v1/auth");
    const hint = sessionHintCookie({ maxAgeSec: 60, secure: false });
    expect(hint).toContain("maskiina_signed_in=1");
    expect(hint).not.toContain("HttpOnly");
  });
});

describe("login validation and finance capabilities", () => {
  test("login requires a company slug", () => {
    expect(loginBodySchema.safeParse({ email: "a@example.test", password: "password1" }).success).toBe(false);
    expect(loginBodySchema.safeParse({ companySlug: "default-company", email: "a@example.test", password: "password1" }).success).toBe(true);
  });

  test("new passwords must be at least 12 characters", () => {
    expect(changePasswordBodySchema.safeParse({ currentPassword: "password1", newPassword: "short" }).success).toBe(false);
    expect(changePasswordBodySchema.safeParse({ currentPassword: "password1", newPassword: "long-enough-password" }).success).toBe(true);
  });

  test("finance can read machines and all time, but cannot manage users", () => {
    const caps = capabilitiesFor({ roles: ["finance"], permissions: [], isCompanyAdmin: false });
    expect(caps.readMachines).toBe(true);
    expect(caps.readAllTimeEntries).toBe(true);
    expect(caps.manageMachines).toBe(false);
    expect(caps.manageUsers).toBe(false);
    expect(caps.manageAutomation).toBe(false);
    expect(caps.manageRates).toBe(true);
    expect(caps.readCostRates).toBe(true);
    expect(caps.exportPayroll).toBe(true);
  });

  test("technicians and leaders cannot export payroll or read cost rates", () => {
    const tech = capabilitiesFor({ roles: ["technician"], permissions: [], isCompanyAdmin: false });
    const leader = capabilitiesFor({ roles: ["leader"], permissions: [], isCompanyAdmin: false });
    expect(tech.exportPayroll).toBe(false);
    expect(tech.readCostRates).toBe(false);
    expect(leader.exportPayroll).toBe(false);
    expect(leader.readCostRates).toBe(false);
  });

  test("a user without a role cannot read machines", () => {
    const caps = capabilitiesFor({ roles: [], permissions: [], isCompanyAdmin: false });
    expect(caps.readMachines).toBe(false);
    expect(caps.readTimeEntries).toBe(false);
  });
});
