const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const {
  uuidParamSchema,
  createProjectBodySchema,
  updateProjectBodySchema,
} = require("../../validators/workshopSchemas");
const workshopService = require("../../services/workshopService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireCapability("readMachines"));

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await workshopService.listProjects(req.auth);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createProjectBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.createProject(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.getProject(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.patch(
  "/:id",
  validate({ params: uuidParamSchema, body: updateProjectBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.updateProject(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await workshopService.deleteProject(req.auth, req.params.id, req);
    res.status(204).send();
  })
);

module.exports = router;
