const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireAdmin } = require("../../middleware/authorize");
const { listAuditLogsQuerySchema } = require("../../validators/auditSchemas");
const { listAuditLogs } = require("../../services/auditQueryService");
const { ApiError } = require("../../utils/apiError");

const router = express.Router();

router.use(requireAuth, requireTenant, requireAdmin);

router.get(
  "/",
  validate({ query: listAuditLogsQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await listAuditLogs(req.auth, req.query);
    res.json({ success: true, data });
  })
);

const refuseWrite = (_req, _res, next) => next(new ApiError(405, "Audit logs are read-only"));
router.post("/", refuseWrite);
router.put("/", refuseWrite);
router.patch("/", refuseWrite);
router.delete("/", refuseWrite);
router.post("/:id", refuseWrite);
router.put("/:id", refuseWrite);
router.patch("/:id", refuseWrite);
router.delete("/:id", refuseWrite);

module.exports = router;
