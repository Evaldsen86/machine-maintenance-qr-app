const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const {
  uuidParamSchema,
  createCustomerBodySchema,
  updateCustomerBodySchema,
  listCustomersQuerySchema,
} = require("../../validators/workshopSchemas");
const workshopService = require("../../services/workshopService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireCapability("readMachines"));

router.get(
  "/",
  validate({ query: listCustomersQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.listCustomers(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createCustomerBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.createCustomer(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.getCustomer(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.patch(
  "/:id",
  validate({ params: uuidParamSchema, body: updateCustomerBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.updateCustomer(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await workshopService.deleteCustomer(req.auth, req.params.id, req);
    res.status(204).send();
  })
);

module.exports = router;
