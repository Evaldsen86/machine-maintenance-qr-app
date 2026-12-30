const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const { uuidParamSchema } = require("../../validators/common");
const { historyQuerySchema } = require("../../validators/timeEntrySchemas");
const {
  createTaskBodySchema,
  updateTaskBodySchema,
  listTasksQuerySchema,
} = require("../../validators/workshopSchemas");
const timeEntryService = require("../../services/timeEntryService");
const workshopService = require("../../services/workshopService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireCapability("readMachines"));

router.get(
  "/",
  validate({ query: listTasksQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.listTasks(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: createTaskBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.createTask(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.get(
  "/:id/time-entries",
  validate({ params: uuidParamSchema, query: historyQuerySchema }),
  asyncHandler(async (req, res) => {
    const entries = await timeEntryService.listHistoryForTask(req.auth, req.params.id, {
      includeArchived: req.query.includeArchived,
    });
    res.json({ success: true, data: entries });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.getTask(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.patch(
  "/:id",
  validate({ params: uuidParamSchema, body: updateTaskBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await workshopService.updateTask(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await workshopService.deleteTask(req.auth, req.params.id, req);
    res.status(204).send();
  })
);

module.exports = router;
