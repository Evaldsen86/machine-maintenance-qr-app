const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const {
  uuidParamSchema,
  createAdjustmentBodySchema,
  listAdjustmentsQuerySchema,
} = require("../../validators/adjustmentSchemas");
const adjustmentService = require("../../services/adjustmentService");

const router = express.Router();

router.use(requireAuth, requireTenant);

router.get(
  "/",
  validate({ query: listAdjustmentsQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await adjustmentService.listAdjustments(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.get(
  "/payroll-candidates",
  asyncHandler(async (req, res) => {
    const data = await adjustmentService.listPayrollAdjustmentCandidates(req.auth);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createAdjustmentBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await adjustmentService.createAdjustment(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await adjustmentService.getAdjustment(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

module.exports = router;
