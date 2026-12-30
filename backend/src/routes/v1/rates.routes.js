const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const {
  uuidParamSchema,
  createRateBodySchema,
  listRatesQuerySchema,
} = require("../../validators/rateSchemas");
const rateService = require("../../services/rateService");

const router = express.Router();

router.use(requireAuth, requireTenant);

router.get(
  "/",
  validate({ query: listRatesQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await rateService.listRates(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createRateBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await rateService.createRate(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await rateService.getRate(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await rateService.deleteRate(req.auth, req.params.id, req);
    res.status(204).send();
  })
);

module.exports = router;
