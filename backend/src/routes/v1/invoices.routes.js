const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const {
  uuidParamSchema,
  createDraftBodySchema,
  patchDraftBodySchema,
  sourceTraceParamSchema,
} = require("../../validators/invoiceSchemas");
const invoiceService = require("../../services/invoiceService");
const uninvoicedOverviewService = require("../../services/uninvoicedOverviewService");
const { delayBodySchema, sourceParamSchema } = require("../../validators/uninvoicedSchemas");
const { z } = require("../../validators/common");

const invoices = express.Router();
const billing = express.Router();

invoices.use(requireAuth, requireTenant, requireCapability("readInvoices"));
billing.use(requireAuth, requireTenant, requireCapability("readInvoices"));

const lineParamSchema = z.object({
  id: z.string().uuid(),
  lineId: z.string().uuid(),
});

const fromSaleBodySchema = createDraftBodySchema.omit({ billableItemIds: true }).extend({
  saleLineId: z.string().uuid(),
});

billing.get(
  "/uninvoiced",
  asyncHandler(async (req, res) => {
    const data = await invoiceService.listUninvoiced(req.auth, req);
    res.json({ success: true, data });
  })
);

billing.get(
  "/uninvoiced-overview",
  asyncHandler(async (req, res) => {
    const data = await uninvoicedOverviewService.getOverview(req.auth, req);
    res.json({ success: true, data });
  })
);

billing.post(
  "/uninvoiced/:sourceId/delay",
  requireCapability("manageInvoices"),
  validate({ params: sourceParamSchema, body: delayBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await uninvoicedOverviewService.recordDelay(req.auth, req.params.sourceId, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

billing.get(
  "/sources/:sourceType/:sourceId",
  validate({ params: sourceTraceParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.getSourceInvoices(req.auth, req.params.sourceType, req.params.sourceId, req);
    res.json({ success: true, data });
  })
);

invoices.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await invoiceService.listInvoices(req.auth, req);
    res.json({ success: true, data });
  })
);

invoices.post(
  "/drafts",
  requireCapability("manageInvoices"),
  validate({ body: createDraftBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.createDraft(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

invoices.post(
  "/from-sale",
  requireCapability("manageInvoices"),
  validate({ body: fromSaleBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.createDraftFromSale(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

invoices.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.getInvoice(req.auth, req.params.id, req);
    res.json({ success: true, data });
  })
);

invoices.get(
  "/:id/trace",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.getInvoiceTrace(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

invoices.patch(
  "/:id",
  requireCapability("manageInvoices"),
  validate({ params: uuidParamSchema, body: patchDraftBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.patchDraft(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

invoices.delete(
  "/:id/lines/:lineId",
  requireCapability("manageInvoices"),
  validate({ params: lineParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.removeDraftLine(req.auth, req.params.id, req.params.lineId, req);
    res.json({ success: true, data });
  })
);

invoices.post(
  "/:id/finalize",
  requireCapability("manageInvoices"),
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.finalizeInvoice(req.auth, req.params.id, req);
    res.json({ success: true, data });
  })
);

invoices.post(
  "/:id/credit-notes",
  requireCapability("manageInvoices"),
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await invoiceService.createCreditNote(req.auth, req.params.id, req);
    res.status(201).json({ success: true, data });
  })
);

module.exports = { invoiceRoutes: invoices, billingRoutes: billing };
