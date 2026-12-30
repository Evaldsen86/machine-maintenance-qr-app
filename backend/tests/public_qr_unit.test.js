const QRCode = require("qrcode");
const { buildPublicMachine, sanitizeFields, PUBLIC_FIELDS } = require("../src/utils/publicQrFields");
const { redactQrTokens, assertProductionSecrets, requireSeedPassword } = require("../src/config/security");
const { capabilitiesFor } = require("../src/utils/accessControl");
const { sanitizeImage } = require("../src/utils/imageSanitizer");
const { createRateLimiter } = require("../src/middleware/rateLimit");
const { createQrBodySchema, validateQrBodySchema, profileBodySchema } = require("../src/validators/qrSchemas");

const machine = { id: "m1", companyId: "c1", name: "Kran 1", brand: "Volvo", model: "FH", serialNumber: "SN1", description: "SECRET", specifications: { price: "SECRET" } };

describe("public field allowlist", () => {
  test("drops unknown fields and nested private data", () => {
    const profile = {
      year: 2020,
      approvedByUserId: "SECRET",
      identificationNumbers: { vin: "VIN1", customer: "SECRET" },
      specifications: { power: "500 hk", price: "SECRET", weight: "SECRET", reach: { note: "SECRET" } },
      equipment: [
        { type: "crane", model: "X", notes: "SECRET", serialNumber: "E1", specifications: { reach: "20 m", cost: "SECRET" } },
        { type: "SECRET" },
      ],
    };
    const out = buildPublicMachine({ machine, profile, images: [{ id: "i1", caption: "Side", companyId: "SECRET" }], fields: [...PUBLIC_FIELDS, "description", "id"] });
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(Object.keys(out).sort()).toEqual(PUBLIC_FIELDS.filter((f) => f !== "category").sort());
    expect(out.equipment).toEqual([{ type: "crane", model: "X", serialNumber: "E1", specifications: { reach: "20 m" } }]);
  });

  test("returns only selected fields", () => {
    expect(buildPublicMachine({ machine, profile: {}, fields: ["model"] })).toEqual({ model: "FH" });
    expect(buildPublicMachine({ machine, profile: {}, fields: [] })).toEqual({});
    expect(sanitizeFields(["__proto__", "constructor", "metadata"])).toEqual([]);
    const out = buildPublicMachine({ machine, profile: { equipment: [{ type: "winch", serialNumber: "E1" }] }, fields: ["equipment"] });
    expect(out.equipment).toEqual([{ type: "winch" }]);
  });

  test("input schemas reject free-form data and client tokens", () => {
    expect(profileBodySchema.safeParse({ isPublished: true, specifications: { price: "1" } }).success).toBe(false);
    expect(profileBodySchema.safeParse({ isPublished: true, notes: "x" }).success).toBe(false);
    expect(createQrBodySchema.safeParse({ machineId: "3f0c1c1e-1111-4222-8333-444455556666", qrToken: "guessable1" }).success).toBe(false);
    expect(validateQrBodySchema.safeParse({ publicSlug: "machine-1" }).success).toBe(false);
    expect(validateQrBodySchema.safeParse({ payloadHash: "abc" }).success).toBe(false);
  });
});

describe("capabilities", () => {
  const caps = (roles = [], permissions = [], isCompanyAdmin = false) => capabilitiesFor({ roles, permissions, isCompanyAdmin });
  test("role-less and external users get nothing", () => {
    for (const roles of [[], ["customer"], ["guest"]]) expect(Object.values(caps(roles)).some(Boolean)).toBe(false);
  });
  test("existing roles and permissions map as expected", () => {
    expect(caps(["technician"])).toMatchObject({ readMachines: true, managePublicQr: false, readAllTimeEntries: false });
    expect(caps(["leader"])).toMatchObject({ readAllTimeEntries: true, managePublicQr: false });
    expect(caps([], [], true).managePublicQr).toBe(true);
    expect(caps(["custom"], ["public_qr:manage"])).toMatchObject({ managePublicQr: true, manageMachines: false });
  });
});

describe("secrets", () => {
  const good = { NODE_ENV: "production", JWT_SECRET: "a9f3c1e7b2d4f6a8c0e2b4d6f8a1c3e5", APP_PUBLIC_URL: "https://app.test" };
  test("production rejects weak configuration", () => {
    expect(() => assertProductionSecrets(good)).not.toThrow();
    expect(() => assertProductionSecrets({ ...good, JWT_SECRET: "change-me-long-random-string-0123456789" })).toThrow();
    expect(() => assertProductionSecrets({ ...good, JWT_SECRET: "short" })).toThrow();
    expect(() => assertProductionSecrets({ ...good, EMAIL_JOB_SECRET: "change-me-email-job-secret" })).toThrow();
    expect(() => assertProductionSecrets({ ...good, APP_PUBLIC_URL: "http://localhost:8081" })).toThrow();
  });
  test("seed requires a real password", () => {
    expect(() => requireSeedPassword({}, "SEED_ADMIN_PASSWORD")).toThrow();
    expect(() => requireSeedPassword({ SEED_PASSWORD: "ChangeMe123456" }, "SEED_ADMIN_PASSWORD")).toThrow();
    expect(requireSeedPassword({ SEED_PASSWORD: "a-long-test-value" }, "X")).toBe("a-long-test-value");
  });
});

describe("images", () => {
  test("strips PNG metadata and rejects other content", async () => {
    const png = await QRCode.toBuffer("x");
    const chunk = Buffer.concat([Buffer.from([0, 0, 0, 6]), Buffer.from("tEXtSECRET"), Buffer.alloc(4)]);
    const dirty = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33), Buffer.from("TAIL")]);
    expect(sanitizeImage(dirty).data.equals(png)).toBe(true);
    expect(sanitizeImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeNull();
  });
  test("strips JPEG EXIF", () => {
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8]), Buffer.from("SECRET"),
      Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 4, 5, 6, 0xff, 0xd9]),
    ]);
    const out = sanitizeImage(jpeg);
    expect(out.mimeType).toBe("image/jpeg");
    expect(out.data.toString("latin1")).not.toContain("SECRET");
  });

  describe("JPEG scans", () => {
    const b = (...bytes) => Buffer.from(bytes);
    const seg = (marker, body = "SECRET") => Buffer.concat([b(0xff, marker, 0, body.length + 2), Buffer.from(body)]);
    const soi = b(0xff, 0xd8);
    const eoi = b(0xff, 0xd9);
    const scan = Buffer.concat([seg(0xda, "S"), b(1, 0xff, 0x00, 2, 0xff, 0xd0, 3)]);
    const table = seg(0xc4, "T");

    test("strips metadata after the first scan and keeps later scans", () => {
      const jpeg = Buffer.concat([soi, scan, seg(0xfe), seg(0xe1), seg(0xf0), table, scan, seg(0xfe), eoi]);
      expect(sanitizeImage(jpeg).data).toEqual(Buffer.concat([soi, scan, table, scan, eoi]));
    });

    test("drops data and further images after the end marker", () => {
      const jpeg = Buffer.concat([soi, scan, eoi, soi, seg(0xe1), scan, eoi]);
      expect(sanitizeImage(jpeg).data).toEqual(Buffer.concat([soi, scan, eoi]));
    });

    test("rejects truncated scans and images without a scan", () => {
      expect(sanitizeImage(Buffer.concat([soi, scan, seg(0xfe)]))).toBeNull();
      expect(sanitizeImage(Buffer.concat([soi, seg(0xdb, "0123456789"), eoi]))).toBeNull();
    });
  });
});

test("log redaction hides public QR tokens in paths and referrers", () => {
  expect(redactQrTokens("/api/v1/public/qr/TOKEN/images/1")).toBe("/api/v1/public/qr/[redacted]/images/1");
  expect(redactQrTokens("https://app.test/q/TOKEN?visning=offentlig")).toBe("https://app.test/q/[redacted]?visning=offentlig");
  expect(redactQrTokens("/api/v1/qr-codes/1")).toBe("/api/v1/qr-codes/1");
  expect(redactQrTokens(undefined)).toBeUndefined();
});

test("rate limiter blocks after the limit", () => {
  const limit = createRateLimiter({ windowMs: 1000, max: 2 });
  const results = [];
  for (let i = 0; i < 3; i++) limit({ ip: "1" }, { set() {} }, (err) => results.push(err?.statusCode || 200));
  expect(results).toEqual([200, 200, 429]);
});
