const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const {
  uuidParamSchema,
  createWorkOrderBodySchema,
  updateWorkOrderBodySchema,
  attachTaskBodySchema,
} = require("../../validators/workshopSchemas");
const workshopService = require("../../services/workshopService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireCapability("readMachines"));

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await workshopService.listWorkOrders(req.auth);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createWorkOrderBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.createWorkOrder(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.getWorkOrder(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.patch(
  "/:id",
  validate({ params: uuidParamSchema, body: updateWorkOrderBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.updateWorkOrder(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.post(
  "/:id/tasks",
  validate({ params: uuidParamSchema, body: attachTaskBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.attachTaskToWorkOrder(req.auth, req.params.id, req.body.taskId, req);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await workshopService.deleteWorkOrder(req.auth, req.params.id, req);
    res.status(204).send();
  })
);

module.exports = router;
