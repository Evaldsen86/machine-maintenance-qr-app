const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const {
  uuidParamSchema,
  partBodySchema,
  updatePartBodySchema,
  consumeBodySchema,
  consumeOfferBodySchema,
  changeBodySchema,
  importBodySchema,
  reservationBodySchema,
  listQuerySchema,
  reservationParamSchema,
} = require("../../validators/inventorySchemas");
const inventoryService = require("../../services/inventoryService");

const router = express.Router();

router.use(requireAuth, requireTenant);

router.get(
  "/",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.listParts(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.get(
  "/movements",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.listMovements(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.get(
  "/sale-lines",
  asyncHandler(async (req, res) => {
    const data = await inventoryService.listSaleLines(req.auth);
    res.json({ success: true, data });
  })
);

router.get(
  "/reservations",
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.listReservations(req.auth, req.query);
    res.json({ success: true, data });
  })
);

router.post(
  "/",
  validate({ body: partBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.createPart(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.post(
  "/consume-offer",
  validate({ body: consumeOfferBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.consumeOffer(req.auth, req.body, req);
    res.json({ success: true, data });
  })
);

router.post(
  "/import",
  validate({ body: importBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.importParts(req.auth, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

router.post(
  "/reservations/:reservationId/release",
  validate({ params: reservationParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.releaseReservation(req.auth, req.params.reservationId, req);
    res.json({ success: true, data });
  })
);

router.get(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.getPart(req.auth, req.params.id);
    res.json({ success: true, data });
  })
);

router.patch(
  "/:id",
  validate({ params: uuidParamSchema, body: updatePartBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.updatePart(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.delete(
  "/:id",
  validate({ params: uuidParamSchema }),
  asyncHandler(async (req, res) => {
    await inventoryService.deletePart(req.auth, req.params.id, req);
    res.json({ success: true, data: { deleted: true } });
  })
);

router.post(
  "/:id/consume",
  validate({ params: uuidParamSchema, body: consumeBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.consumePart(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.post(
  "/:id/change",
  validate({ params: uuidParamSchema, body: changeBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.changeQuantity(req.auth, req.params.id, req.body, req);
    res.json({ success: true, data });
  })
);

router.post(
  "/:id/reservations",
  validate({ params: uuidParamSchema, body: reservationBodySchema }),
  asyncHandler(async (req, res) => {
    const data = await inventoryService.createReservation(req.auth, req.params.id, req.body, req);
    res.status(201).json({ success: true, data });
  })
);

module.exports = router;
