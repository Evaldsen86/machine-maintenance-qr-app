const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const {
  uuidParamSchema,
  createPeriodBodySchema,
  createExportBodySchema,
  addLinesBodySchema,
  addAdjustmentsBodySchema,
  lineParamSchema,
} = require("../../validators/payrollSchemas");
const payrollService = require("../../services/payrollService");

const periods = express.Router();
const exportsRouter = express.Router();

periods.use(requireAuth, requireTenant, requireCapability("exportPayroll"));
exportsRouter.use(requireAuth, requireTenant, requireCapability("exportPayroll"));

periods.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await payrollService.listPeriods(req.auth);
    res.json({ success: true, data });
  })
);

periods.post(
  "/",
  validate({ body: createPeriodBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.createPeriod(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

periods.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.getPeriod(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

exportsRouter.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.getExport(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

exportsRouter.post(
  "/",
  validate({ body: createExportBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.createExport(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

exportsRouter.post(
  "/:id/lines",
  validate({ params: uuidParamSchema, body: addLinesBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.addLines(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

exportsRouter.post(
  "/:id/adjustments",
  validate({ params: uuidParamSchema, body: addAdjustmentsBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.addAdjustmentLines(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

exportsRouter.delete(
  "/:id/lines/:lineId",
  validate({ params: lineParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.removeLine(req.auth, req.params.id, req.params.lineId, req);
    res.json({ success: true, data });
  })
);

exportsRouter.post(
  "/:id/finalize",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await payrollService.finalizeExport(req.auth, req.params.id, req);
    res.json({ success: true, data });
  })
);

exportsRouter.get(
  "/:id/csv",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const file = await payrollService.exportCsv(req.auth, req.params.id);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Payroll-Csv-Format", "temporary");
    res.send(file.csv);
  })
);

module.exports = { payrollPeriodRoutes: periods, payrollExportRoutes: exportsRouter };
