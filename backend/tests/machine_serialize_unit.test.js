const { serializeMachine, serializeEquipment } = require("../src/utils/machineSerialize");

describe("machine serialization", () => {
  test("maps equipment fields used by the machine screens", () => {
    const equipment = serializeEquipment({
      id: "e1",
      type: "crane",
      brand: "Hiab",
      model: "X-HiPro",
      serialNumber: "EQ-1",
      year: "2021",
      nextServiceDate: "2026-12-01",
      lastServiceDate: "2026-06-01",
      specifications: { reach: "18 m" },
      images: ["https://example.test/crane.jpg"],
      models3D: [],
      manuals: ["manual.pdf"],
    });
    expect(equipment).toMatchObject({
      type: "crane",
      brand: "Hiab",
      model: "X-HiPro",
      serialNumber: "EQ-1",
      year: "2021",
      specifications: { reach: "18 m" },
    });
  });

  test("exposes a public QR URL and never includes another tenant", () => {
    process.env.APP_PUBLIC_URL = process.env.APP_PUBLIC_URL || "http://localhost:8081";
    const machine = serializeMachine({
      id: "m1",
      name: "Lastbil 1",
      model: "FH",
      brand: "Volvo",
      serialNumber: "SN-1",
      status: "active",
      description: null,
      locationName: "Værksted",
      locationAddress: null,
      latitude: "64.1",
      longitude: "-51.7",
      specifications: null,
      metadata: { year: "2020" },
      createdAt: new Date("2026-01-01"),
      updatedAt: new Date("2026-01-02"),
      equipment: [{ id: "e1", type: "truck", model: "FH", specifications: {}, images: [] }],
      qrCodes: [{ status: "active", publicToken: "a".repeat(43), expiresAt: null, deletedAt: null }],
    });
    expect(machine.year).toBe("2020");
    expect(machine.equipment).toHaveLength(1);
    expect(machine.publicUrl).toContain("/q/");
    expect(machine.qrCode).toBe(machine.publicUrl);
    expect(machine.latitude).toBe(64.1);
    expect(machine.companyId).toBeUndefined();
  });
});
