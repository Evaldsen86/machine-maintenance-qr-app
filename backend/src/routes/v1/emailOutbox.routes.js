const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireAdmin } = require("../../middleware/authorize");
const { prisma } = require("../../lib/prisma");

const router = express.Router();

router.get(
  "/",
  requireAuth,
  requireTenant,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const rows = await prisma.emailOutbox.findMany({
      where: { companyId: req.tenant.companyId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        notificationType: true,
        entityType: true,
        entityId: true,
        recipientEmail: true,
        subject: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
        lastError: true,
        isSimulated: true,
        sentAt: true,
        createdAt: true,
      },
    });
    res.json({ success: true, data: rows });
  })
);

module.exports = router;
