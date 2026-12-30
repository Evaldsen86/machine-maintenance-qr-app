const express = require("express");
const { prisma } = require("../../lib/prisma");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant, withTenantScope } = require("../../middleware/tenant");
const { requireAdmin, requireCapability } = require("../../middleware/authorize");
const {
  createMachineBodySchema,
  updateMachineBodySchema,
  machineIdParamSchema,
  listMachinesQuerySchema,
} = require("../../validators/machineSchemas");
const { historyQuerySchema } = require("../../validators/timeEntrySchemas");
const { ApiError } = require("../../utils/apiError");
const timeEntryService = require("../../services/timeEntryService");
const { replaceEquipment } = require("../../services/machineEquipmentService");
const publicQrService = require("../../services/publicQrService");
const { serializeMachine, machineInclude } = require("../../utils/machineSerialize");
const { capabilitiesFor } = require("../../utils/accessControl");
const { recordAuditLog } = require("../../services/auditLogService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireCapability("readMachines"));

const searchWhere = (q) => {
  if (!q) return {};
  return {
    OR: [
      { name: { contains: q, mode: "insensitive" } },
      { model: { contains: q, mode: "insensitive" } },
      { serialNumber: { contains: q, mode: "insensitive" } },
      { locationName: { contains: q, mode: "insensitive" } },
      { brand: { contains: q, mode: "insensitive" } },
    ],
  };
};

const loadMachine = (req, id) =>
  prisma.machine.findFirst({
    where: withTenantScope({ id, deletedAt: null }, req),
    include: machineInclude,
  });

const metadataFromBody = (body, existing = {}) => {
  const metadata = { ...(existing && typeof existing === "object" ? existing : {}), ...(body.metadata || {}) };
  if (body.year !== undefined) metadata.year = body.year;
  return Object.keys(metadata).length ? metadata : undefined;
};

router.get(
  "/",
  validate({ query: listMachinesQuerySchema }),
  asyncHandler(async (req, res) => {
    const machines = await prisma.machine.findMany({
      where: withTenantScope({ deletedAt: null, ...searchWhere(req.query.q) }, req),
      include: machineInclude,
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: machines.map(serializeMachine) });
  })
);

router.get(
  "/:id/time-entries",
  validate({ params: machineIdParamSchema, query: historyQuerySchema }),
  asyncHandler(async (req, res) => {
    const entries = await timeEntryService.listHistoryForMachine(req.auth, req.params.id, {
      includeArchived: req.query.includeArchived,
    });
    res.json({ success: true, data: entries });
  })
);

router.get(
  "/:id",
  validate({ params: machineIdParamSchema }),
  asyncHandler(async (req, res) => {
    let machine = await loadMachine(req, req.params.id);
    if (!machine) throw new ApiError(404, "Machine not found");
    if (!serializeMachine(machine).publicUrl && capabilitiesFor(req.auth).managePublicQr) {
      const previousQr = await prisma.qRCode.findFirst({
        where: withTenantScope({ machineId: machine.id }, req),
        select: { id: true },
      });
      // Issue a code only when this machine has never had one. A revoked or
      // expired code stays inactive until an administrator creates a replacement.
      if (!previousQr) {
        await publicQrService.createQrCode(req.auth, { machineId: machine.id }, req);
        machine = await loadMachine(req, req.params.id);
      }
    }
    res.json({ success: true, data: serializeMachine(machine) });
  })
);

router.post(
  "/",
  requireAdmin,
  validate({ body: createMachineBodySchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.machine.findFirst({
      where: withTenantScope({ serialNumber: req.body.serialNumber, deletedAt: null }, req),
      select: { id: true },
    });
    if (existing) throw new ApiError(409, "Machine serial number already exists");

    const { equipment, year, ...fields } = req.body;
    const metadata = metadataFromBody({ ...req.body, year }, fields.metadata);
    const created = await prisma.$transaction(async (tx) => {
      const machine = await tx.machine.create({
        data: { ...fields, metadata, companyId: req.tenant.companyId },
      });
      if (equipment) {
        await replaceEquipment(tx, { companyId: req.tenant.companyId, machineId: machine.id, equipment });
      }
      await recordAuditLog({
        tx,
        companyId: req.tenant.companyId,
        actorUserId: req.auth.userId,
        action: "create",
        entityType: "machine",
        entityId: machine.id,
        machineId: machine.id,
        details: { serialNumber: machine.serialNumber },
        ipAddress: req.ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
      });
      return machine;
    });

    if (capabilitiesFor(req.auth).managePublicQr) {
      await publicQrService.createQrCode(req.auth, { machineId: created.id }, req);
    }

    const machine = await loadMachine(req, created.id);
    res.status(201).json({ success: true, data: serializeMachine(machine) });
  })
);

router.patch(
  "/:id",
  requireAdmin,
  validate({ params: machineIdParamSchema, body: updateMachineBodySchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.machine.findFirst({
      where: withTenantScope({ id: req.params.id, deletedAt: null }, req),
    });
    if (!existing) throw new ApiError(404, "Machine not found");

    if (req.body.serialNumber && req.body.serialNumber !== existing.serialNumber) {
      const clash = await prisma.machine.findFirst({
        where: withTenantScope({ serialNumber: req.body.serialNumber, deletedAt: null }, req),
        select: { id: true },
      });
      if (clash) throw new ApiError(409, "Machine serial number already exists");
    }

    const { equipment, year, ...fields } = req.body;
    const data = { ...fields };
    if (year !== undefined || req.body.metadata) {
      data.metadata = metadataFromBody({ metadata: req.body.metadata, year }, existing.metadata);
    }

    await prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) {
        await tx.machine.update({ where: { id: req.params.id }, data });
      }
      if (equipment) {
        await replaceEquipment(tx, { companyId: req.tenant.companyId, machineId: req.params.id, equipment });
      }
      await recordAuditLog({
        tx,
        companyId: req.tenant.companyId,
        actorUserId: req.auth.userId,
        action: "update",
        entityType: "machine",
        entityId: req.params.id,
        machineId: req.params.id,
        details: { fields: Object.keys(req.body) },
        ipAddress: req.ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
      });
    });

    const machine = await loadMachine(req, req.params.id);
    res.json({ success: true, data: serializeMachine(machine) });
  })
);

router.delete(
  "/:id",
  requireAdmin,
  validate({ params: machineIdParamSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.machine.findFirst({
      where: withTenantScope({ id: req.params.id, deletedAt: null }, req),
      select: { id: true },
    });
    if (!existing) throw new ApiError(404, "Machine not found");

    await prisma.$transaction(async (tx) => {
      await tx.machine.update({ where: { id: req.params.id }, data: { deletedAt: new Date() } });
      await tx.machineEquipment.updateMany({
        where: withTenantScope({ machineId: req.params.id, deletedAt: null }, req),
        data: { deletedAt: new Date() },
      });
      await tx.qRCode.updateMany({
        where: withTenantScope({ machineId: req.params.id, status: "active" }, req),
        data: { status: "revoked", revokedAt: new Date() },
      });
      await recordAuditLog({
        tx,
        companyId: req.tenant.companyId,
        actorUserId: req.auth.userId,
        action: "delete",
        entityType: "machine",
        entityId: req.params.id,
        machineId: req.params.id,
        details: { soft: true },
        ipAddress: req.ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
      });
    });
    res.status(204).send();
  })
);

module.exports = router;
