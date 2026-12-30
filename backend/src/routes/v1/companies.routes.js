const express = require("express");
const { prisma } = require("../../lib/prisma");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { createCompanyBodySchema } = require("../../validators/companySchemas");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireAdmin } = require("../../middleware/authorize");
const { ApiError } = require("../../utils/apiError");
const env = require("../../config/env");
const { recordAuditLog } = require("../../services/auditLogService");

const router = express.Router();

router.get(
  "/me",
  requireAuth,
  requireTenant,
  asyncHandler(async (req, res) => {
    const company = await prisma.company.findUnique({
      where: { id: req.tenant.companyId },
    });
    res.json({ success: true, data: company });
  })
);

router.post(
  "/",
  requireAuth,
  requireAdmin,
  (_req, _res, next) =>
    // A company admin is not a platform admin; provisioning is done by operators.
    env.nodeEnv === "production" ? next(new ApiError(403, "Company creation is disabled")) : next(),
  validate({ body: createCompanyBodySchema }),
  asyncHandler(async (req, res) => {
    const company = await prisma.$transaction(async (tx) => {
      const created = await tx.company.create({
        data: req.body,
      });
      await recordAuditLog({
        tx,
        companyId: created.id,
        actorUserId: req.auth.userId,
        action: "create",
        entityType: "company",
        entityId: created.id,
        details: { slug: created.slug },
        ipAddress: req.ip,
        userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 300) : null,
      });
      return created;
    });
    res.status(201).json({ success: true, data: company });
  })
);

module.exports = router;

