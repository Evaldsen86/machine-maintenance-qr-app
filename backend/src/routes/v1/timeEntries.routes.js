const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const {
  startTimeEntryBodySchema,
  stopTimeEntryBodySchema,
  patchTimeEntryBodySchema,
  createManualTimeEntryBodySchema,
  listTimeEntriesQuerySchema,
  batchApproveBodySchema,
  leaderNotesBodySchema,
  optionalLeaderNotesBodySchema,
  adminOverrideBodySchema,
  timeEntryIdParamSchema,
} = require("../../validators/timeEntrySchemas");
const { payrollCandidatesQuerySchema } = require("../../validators/payrollSchemas");
const timeEntryService = require("../../services/timeEntryService");
const payrollService = require("../../services/payrollService");

const router = express.Router();

router.use(requireAuth, requireTenant);

router.get(
  "/",
  validate({ query: listTimeEntriesQuerySchema }),
  asyncHandler(async (req, res) => {
    const entries = await timeEntryService.listTimeEntries(req.auth, req.query);
    res.json({ success: true, data: entries });
  })
);

router.post(
  "/",
  validate({ body: createManualTimeEntryBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.createManualTimeEntry(req.auth, req.body, req);
    res.status(201).json({ success: true, data: entry });
  })
);

router.post(
  "/batch-approve",
  validate({ body: batchApproveBodySchema }),
  asyncHandler(async (req, res) => {
    const result = await timeEntryService.batchApproveTimeEntries(req.auth, req.body, req);
    res.json({ success: true, data: result });
  })
);

router.post(
  "/start",
  validate({ body: startTimeEntryBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.startTimer(req.auth, req.body, req);
    res.status(201).json({ success: true, data: entry });
  })
);

router.get(
  "/active",
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.getActiveTimer(req.auth);
    res.json({ success: true, data: entry });
  })
);

router.get(
  "/queue",
  asyncHandler(async (req, res) => {
    const entries = await timeEntryService.getApprovalQueue(req.auth);
    res.json({ success: true, data: entries });
  })
);

router.get(
  "/payroll-candidates",
  validate({ query: payrollCandidatesQuerySchema }),
  asyncHandler(async (req, res) => {
    const entries = await payrollService.listCandidates(req.auth, req.query);
    res.json({ success: true, data: entries });
  })
);

router.get(
  "/:id",
  validate({ params: timeEntryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.getTimeEntry(req.auth, req.params.id);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/stop",
  validate({ params: timeEntryIdParamSchema, body: stopTimeEntryBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.stopTimer(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/submit",
  validate({ params: timeEntryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.submitTimeEntry(req.auth, req.params.id, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/approve",
  validate({ params: timeEntryIdParamSchema, body: optionalLeaderNotesBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.approveTimeEntry(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/reject",
  validate({ params: timeEntryIdParamSchema, body: leaderNotesBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.rejectTimeEntry(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/request-correction",
  validate({ params: timeEntryIdParamSchema, body: leaderNotesBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.requestCorrection(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/archive",
  validate({ params: timeEntryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.archiveTimeEntry(req.auth, req.params.id, req);
    res.json({ success: true, data: entry });
  })
);

router.post(
  "/:id/unarchive",
  validate({ params: timeEntryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.unarchiveTimeEntry(req.auth, req.params.id, req);
    res.json({ success: true, data: entry });
  })
);

router.delete(
  "/:id",
  validate({ params: timeEntryIdParamSchema }),
  asyncHandler(async (req, res) => {
    const result = await timeEntryService.deleteTimeEntry(req.auth, req.params.id, req);
    res.json({ success: true, data: result });
  })
);

router.patch(
  "/:id/admin",
  validate({ params: timeEntryIdParamSchema, body: adminOverrideBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.adminOverride(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

router.patch(
  "/:id",
  validate({ params: timeEntryIdParamSchema, body: patchTimeEntryBodySchema }),
  asyncHandler(async (req, res) => {
    const entry = await timeEntryService.patchTimeEntry(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data: entry });
  })
);

module.exports = router;
