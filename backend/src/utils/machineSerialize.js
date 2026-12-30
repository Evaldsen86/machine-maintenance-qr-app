const { serializeTask, taskInclude } = require("./taskSerialize");

const asNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const asStringArray = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

const serializeEquipment = (row) => ({
  id: row.id,
  type: row.type,
  brand: row.brand || undefined,
  model: row.model,
  serialNumber: row.serialNumber || undefined,
  year: row.year || undefined,
  nextServiceDate: row.nextServiceDate || undefined,
  lastServiceDate: row.lastServiceDate || undefined,
  specifications: row.specifications && typeof row.specifications === "object" ? row.specifications : {},
  images: asStringArray(row.images),
  models3D: Array.isArray(row.models3D) ? row.models3D : [],
  manuals: asStringArray(row.manuals),
});

const activePublicUrl = (qrCodes = []) => {
  const live = qrCodes.find(
    (qr) =>
      qr.status === "active" &&
      qr.publicToken &&
      !qr.deletedAt &&
      (!qr.expiresAt || qr.expiresAt > new Date())
  );
  const base = (process.env.APP_PUBLIC_URL || "http://localhost:8081").replace(/\/$/, "");
  return live ? `${base}/q/${live.publicToken}` : null;
};

const serializeMachine = (machine) => {
  const metadata = machine.metadata && typeof machine.metadata === "object" ? machine.metadata : {};
  const publicUrl = activePublicUrl(machine.qrCodes);
  return {
    id: machine.id,
    companyId: machine.companyId,
    name: machine.name,
    model: machine.model,
    brand: machine.brand,
    serialNumber: machine.serialNumber,
    status: machine.status,
    description: machine.description,
    locationName: machine.locationName,
    locationAddress: machine.locationAddress,
    latitude: asNumber(machine.latitude),
    longitude: asNumber(machine.longitude),
    specifications: machine.specifications,
    metadata: machine.metadata,
    year: metadata.year || null,
    images: asStringArray(metadata.images),
    models3D: Array.isArray(metadata.models3D) ? metadata.models3D : [],
    editPermissions: Array.isArray(metadata.editPermissions) ? metadata.editPermissions : undefined,
    createdAt: machine.createdAt,
    updatedAt: machine.updatedAt,
    equipment: (machine.equipment || []).map(serializeEquipment),
    tasks: (machine.tasks || []).map(serializeTask),
    qrCode: publicUrl,
    publicUrl,
  };
};

const machineInclude = {
  equipment: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  },
  qrCodes: {
    where: { deletedAt: null, status: "active" },
    orderBy: { createdAt: "desc" },
  },
  tasks: {
    where: { deletedAt: null },
    include: taskInclude,
    orderBy: { createdAt: "desc" },
  },
};

module.exports = { serializeMachine, serializeEquipment, machineInclude, activePublicUrl };
