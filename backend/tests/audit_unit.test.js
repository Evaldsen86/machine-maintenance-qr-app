const { sanitizeDetails } = require("../src/services/auditLogService");

describe("audit detail sanitizing", () => {
  test("redacts secrets and tokens from stored details", () => {
    const clean = sanitizeDetails({
      email: "admin@example.test",
      password: "super-secret-password",
      passwordHash: "hash-value",
      refreshToken: "refresh-raw",
      accessToken: "access-raw",
      jwt: "jwt-raw",
      qrToken: "qr-secret",
      cookie: "maskiina_refresh=abc",
      nested: { temporaryPassword: "temp-secret", note: "ok" },
    });
    const text = JSON.stringify(clean);
    expect(clean.email).toBe("admin@example.test");
    expect(clean.nested.note).toBe("ok");
    expect(text).not.toContain("super-secret-password");
    expect(text).not.toContain("hash-value");
    expect(text).not.toContain("refresh-raw");
    expect(text).not.toContain("access-raw");
    expect(text).not.toContain("jwt-raw");
    expect(text).not.toContain("qr-secret");
    expect(text).not.toContain("maskiina_refresh=abc");
    expect(text).not.toContain("temp-secret");
  });
});
