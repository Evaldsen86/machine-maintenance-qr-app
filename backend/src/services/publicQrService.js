const crypto = require("crypto");
const env = require("../config/env");
const { prisma } = require("../lib/prisma");
const { ApiError } = require("../utils/apiError");
const { recordAuditLog } = require("./auditLogService");
const { sanitizeImage } = require("../utils/imageSanitizer");
const fields = require("../utils/publicQrFields");

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 1024 * 1024;

const generateToken = () => crypto.randomBytes(32).toString("base64url");
const publicUrlFor = (token) => `${env.appPublicUrl}/q/${token}`;
const notFound = () => new ApiError(404, "Not found");

const audit = (tx, auth, req, action, entityType, entityId, machineId, details) =>
  recordAuditLog({
    tx,
    companyId: auth.companyId,
    actorUserId: auth.userId,
    action,
    entityType,
    entityId,
    machineId,
    details,
    ipAddress: req?.ip,
    userAgent: req?.get?.("user-agent"),
  });

const serializeQr = (qr) => {
  const live = qr.status === "active" && (!qr.expiresAt || qr.expiresAt > new Date());
  return {
    id: qr.id,
    machineId: qr.machineId,
    status: qr.status === "active" && !live ? "expired" : qr.status,
    isPublic: Boolean(qr.publicToken),
    publicUrl: qr.publicToken && live ? publicUrlFor(qr.publicToken) : null,
    expiresAt: qr.expiresAt,
    revokedAt: qr.revokedAt,
    lastScannedAt: qr.lastScannedAt,
    createdAt: qr.createdAt,
  };
};

const findMachine = async (companyId, id) => {
  const machine = await prisma.machine.findFirst({
    where: { id, companyId, deletedAt: null },
    select: { id: true, name: true, brand: true, model: true, serialNumber: true },
  });
  if (!machine) throw new ApiError(404, "Machine not found");
  return machine;
};

// ---- Company settings ----

const getSettings = async (companyId) => {
  const row = await prisma.companyPublicQrSetting.findUnique({ where: { companyId } });
  return {
    enabled: row ? row.enabled : false,
    publicFields: row ? fields.sanitizeFields(row.publicFields) : fields.DEFAULT_PUBLIC_FIELDS,
    catalog: {
      fields: fields.PUBLIC_FIELDS,
      identificationKeys: fields.IDENTIFICATION_KEYS,
      specificationKeys: fields.SPECIFICATION_KEYS,
      equipmentTypes: fields.EQUIPMENT_TYPES,
    },
  };
};

const updateSettings = async (auth, body, req) => {
  const data = { enabled: body.enabled, publicFields: fields.sanitizeFields(body.publicFields) };
  await prisma.$transaction(async (tx) => {
    const row = await tx.companyPublicQrSetting.upsert({
      where: { companyId: auth.companyId },
      update: data,
      create: { companyId: auth.companyId, ...data },
    });
    await audit(tx, auth, req, "update", "public_qr_settings", row.id, null, data);
  });
  return getSettings(auth.companyId);
};

// ---- QR codes ----

const listQrCodes = async (companyId, machineId) => {
  const rows = await prisma.qRCode.findMany({
    where: { companyId, deletedAt: null, ...(machineId ? { machineId } : {}) },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(serializeQr);
};

const findQr = async (companyId, id) => {
  const qr = await prisma.qRCode.findFirst({ where: { id, companyId, deletedAt: null } });
  if (!qr) throw new ApiError(404, "QR code not found");
  return qr;
};

const getQrCode = async (companyId, id) => serializeQr(await findQr(companyId, id));

const insertQr = async (tx, auth, req, machineId, expiresAt) => {
  const token = generateToken();
  const qr = await tx.qRCode.create({
    data: { companyId: auth.companyId, machineId, qrToken: token, publicToken: token, expiresAt },
  });
  await audit(tx, auth, req, "create", "qr_code", qr.id, machineId);
  return qr;
};

const markRevoked = async (tx, auth, req, qr) => {
  const updated = await tx.qRCode.update({
    where: { id: qr.id },
    data: { status: "revoked", revokedAt: qr.revokedAt || new Date() },
  });
  await audit(tx, auth, req, "status_change", "qr_code", qr.id, qr.machineId, { status: "revoked" });
  return updated;
};

const createQrCode = async (auth, body, req) => {
  await findMachine(auth.companyId, body.machineId);
  const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
  if (expiresAt && expiresAt <= new Date()) throw new ApiError(400, "expiresAt must be in the future");
  return serializeQr(await prisma.$transaction((tx) => insertQr(tx, auth, req, body.machineId, expiresAt)));
};

const revokeQrCode = async (auth, id, req) => {
  const qr = await findQr(auth.companyId, id);
  return serializeQr(await prisma.$transaction((tx) => markRevoked(tx, auth, req, qr)));
};

const rotateQrCode = async (auth, id, req) => {
  const qr = await findQr(auth.companyId, id);
  await findMachine(auth.companyId, qr.machineId);
  if (qr.expiresAt && qr.expiresAt <= new Date()) throw new ApiError(409, "Only an active QR code can be replaced");
  const next = await prisma.$transaction(async (tx) => {
    const { count } = await tx.qRCode.updateMany({
      where: { id: qr.id, status: "active" },
      data: { status: "revoked", revokedAt: new Date() },
    });
    if (count === 0) throw new ApiError(409, "Only an active QR code can be replaced");
    await audit(tx, auth, req, "status_change", "qr_code", qr.id, qr.machineId, { status: "revoked", rotated: true });
    // Rotation replaces the token only; a time-limited code stays time-limited.
    return insertQr(tx, auth, req, qr.machineId, qr.expiresAt);
  });
  return serializeQr(next);
};

// Resolves a scanned token to the internal machine for staff of the same company.
const resolveInternal = async (auth, qrToken, req) => {
  const qr = await prisma.qRCode.findFirst({
    where: {
      companyId: auth.companyId,
      qrToken,
      deletedAt: null,
      status: "active",
      machine: { companyId: auth.companyId, deletedAt: null },
    },
    include: { machine: true },
  });
  if (!qr) throw new ApiError(404, "QR code not found");
  if (qr.expiresAt && qr.expiresAt <= new Date()) throw new ApiError(410, "QR code expired");
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.qRCode.update({ where: { id: qr.id }, data: { lastScannedAt: new Date() } });
    await audit(tx, auth, req, "update", "qr_code", qr.id, qr.machineId, { scanned: true });
    return row;
  });
  const { publicUrl: _omitted, ...rest } = serializeQr(updated);
  return { ...rest, machine: qr.machine };
};

// ---- Per-machine profile ----

const listImages = (companyId, machineId) =>
  prisma.machinePublicImage.findMany({
    where: { companyId, machineId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, caption: true },
  });

const getProfile = async (companyId, machineId) => {
  const machine = await findMachine(companyId, machineId);
  const [row, images, settings] = await Promise.all([
    prisma.machinePublicProfile.findFirst({ where: { companyId, machineId } }),
    listImages(companyId, machineId),
    getSettings(companyId),
  ]);
  const profile = {
    isPublished: row?.isPublished ?? false,
    approvedAt: row?.approvedAt ?? null,
    publicName: row?.publicName ?? "",
    category: row?.category ?? "",
    year: row?.year ?? null,
    identificationNumbers: row?.identificationNumbers ?? {},
    specifications: row?.specifications ?? {},
    equipment: row?.equipment ?? [],
  };
  return {
    profile,
    images,
    settings,
    preview: fields.buildPublicMachine({ machine, profile, images, fields: settings.publicFields }),
  };
};

const updateProfile = async (auth, machineId, body, req) => {
  await findMachine(auth.companyId, machineId);
  const data = {
    isPublished: body.isPublished,
    approvedAt: body.isPublished ? new Date() : null,
    approvedByUserId: body.isPublished ? auth.userId : null,
    publicName: body.publicName || null,
    category: body.category || null,
    year: body.year ?? null,
    identificationNumbers: body.identificationNumbers,
    specifications: body.specifications,
    equipment: body.equipment,
  };
  await prisma.$transaction(async (tx) => {
    const row = await tx.machinePublicProfile.upsert({
      where: { machineId },
      update: data,
      create: { companyId: auth.companyId, machineId, ...data },
    });
    await audit(tx, auth, req, body.isPublished ? "approve" : "update", "machine_public_profile", row.id, machineId, {
      isPublished: body.isPublished,
    });
  });
  return getProfile(auth.companyId, machineId);
};

const addImage = async (auth, machineId, body, req) => {
  await findMachine(auth.companyId, machineId);
  const raw = Buffer.from(body.dataBase64, "base64");
  if (raw.length > MAX_IMAGE_BYTES) throw new ApiError(413, "Image exceeds 1 MB");
  const image = sanitizeImage(raw);
  if (!image) throw new ApiError(400, "Only JPEG and PNG images are accepted");
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM machines WHERE id = ${machineId}::uuid FOR UPDATE`;
    const count = await tx.machinePublicImage.count({ where: { companyId: auth.companyId, machineId } });
    if (count >= MAX_IMAGES) throw new ApiError(409, `At most ${MAX_IMAGES} public images per machine`);
    const row = await tx.machinePublicImage.create({
      data: { companyId: auth.companyId, machineId, caption: body.caption || null, sortOrder: count, ...image },
      select: { id: true, caption: true },
    });
    await audit(tx, auth, req, "upload", "machine_public_image", row.id, machineId);
    return row;
  });
};

const getImage = async (companyId, machineId, id) => {
  await findMachine(companyId, machineId);
  const image = await prisma.machinePublicImage.findFirst({
    where: { id, companyId, machineId },
    select: { mimeType: true, data: true },
  });
  if (!image) throw notFound();
  return image;
};

const deleteImage = async (auth, machineId, id, req) => {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.machinePublicImage.deleteMany({ where: { id, machineId, companyId: auth.companyId } });
    if (!count) throw notFound();
    await audit(tx, auth, req, "delete", "machine_public_image", id, machineId);
  });
};

// ---- Anonymous access ----

// Every failure looks identical so callers learn nothing about why.
const resolvePublic = async (token) => {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) throw notFound();
  const qr = await prisma.qRCode.findFirst({
    where: {
      publicToken: token,
      status: "active",
      deletedAt: null,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      company: { status: "active", deletedAt: null, publicQrSetting: { enabled: true } },
      machine: { deletedAt: null, publicProfile: { isPublished: true } },
    },
    select: {
      id: true,
      companyId: true,
      machineId: true,
      lastScannedAt: true,
      company: { select: { publicQrSetting: { select: { publicFields: true } } } },
      machine: {
        select: {
          companyId: true,
          name: true,
          brand: true,
          model: true,
          serialNumber: true,
          publicProfile: {
            select: {
              companyId: true,
              publicName: true,
              category: true,
              year: true,
              identificationNumbers: true,
              specifications: true,
              equipment: true,
            },
          },
        },
      },
    },
  });
  if (!qr || qr.machine.companyId !== qr.companyId || qr.machine.publicProfile.companyId !== qr.companyId) {
    throw notFound();
  }
  return { ...qr, fields: fields.sanitizeFields(qr.company.publicQrSetting.publicFields) };
};

const getPublicMachine = async (token) => {
  const qr = await resolvePublic(token);
  const images = qr.fields.includes("images") ? await listImages(qr.companyId, qr.machineId) : [];
  // Only a coarse timestamp is kept; anonymous visitors' IP addresses are not stored.
  if (!qr.lastScannedAt || Date.now() - qr.lastScannedAt.getTime() > 60_000) {
    const scannedBefore = new Date(Date.now() - 60_000);
    await prisma.$transaction(async (tx) => {
      const updated = await tx.qRCode.updateMany({
        where: {
          id: qr.id,
          OR: [{ lastScannedAt: null }, { lastScannedAt: { lte: scannedBefore } }],
        },
        data: { lastScannedAt: new Date() },
      });
      if (!updated.count) return;
      await recordAuditLog({
        tx,
        companyId: qr.companyId,
        action: "update",
        entityType: "qr_code",
        entityId: qr.id,
        machineId: qr.machineId,
        details: { scanned: true, public: true },
      });
    });
  }
  return fields.buildPublicMachine({ machine: qr.machine, profile: qr.machine.publicProfile, images, fields: qr.fields });
};

const getPublicImage = async (token, imageId) => {
  const qr = await resolvePublic(token);
  if (!qr.fields.includes("images") || !UUID_PATTERN.test(imageId)) throw notFound();
  const image = await prisma.machinePublicImage.findFirst({
    where: { id: imageId, companyId: qr.companyId, machineId: qr.machineId },
    select: { mimeType: true, data: true },
  });
  if (!image) throw notFound();
  return image;
};

module.exports = {
  getSettings,
  updateSettings,
  listQrCodes,
  getQrCode,
  createQrCode,
  revokeQrCode,
  rotateQrCode,
  resolveInternal,
  getProfile,
  updateProfile,
  addImage,
  getImage,
  deleteImage,
  getPublicMachine,
  getPublicImage,
};
