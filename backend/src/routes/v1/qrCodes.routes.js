const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const s = require("../../validators/qrSchemas");
const service = require("../../services/publicQrService");

const router = express.Router();
const manage = requireCapability("managePublicQr");
const byId = validate({ params: s.qrIdParamSchema });
const ok = (fn, status = 200) => asyncHandler(async (req, res) => res.status(status).json({ success: true, data: await fn(req) }));

const sendImage = (res, image) => {
  res.set({
    "Content-Type": image.mimeType,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
  });
  res.send(Buffer.from(image.data));
};

router.use(requireAuth, requireTenant);

router.post(
  "/validate",
  requireCapability("readMachines"),
  validate({ body: s.validateQrBodySchema }),
  ok((req) => service.resolveInternal(req.auth, req.body.qrToken, req))
);

router.get("/settings", manage, ok((req) => service.getSettings(req.auth.companyId)));
router.put("/settings", manage, validate({ body: s.settingsBodySchema }), ok((req) => service.updateSettings(req.auth, req.body, req)));

router.get("/machines/:id/profile", manage, byId, ok((req) => service.getProfile(req.auth.companyId, req.params.id)));
router.put(
  "/machines/:id/profile",
  manage,
  validate({ params: s.qrIdParamSchema, body: s.profileBodySchema }),
  ok((req) => service.updateProfile(req.auth, req.params.id, req.body, req))
);
router.post(
  "/machines/:id/images",
  manage,
  validate({ params: s.qrIdParamSchema, body: s.imageBodySchema }),
  ok((req) => service.addImage(req.auth, req.params.id, req.body, req), 201)
);
router.get(
  "/machines/:id/images/:imageId",
  manage,
  validate({ params: s.imageParamSchema }),
  asyncHandler(async (req, res) => sendImage(res, await service.getImage(req.auth.companyId, req.params.id, req.params.imageId)))
);
router.delete(
  "/machines/:id/images/:imageId",
  manage,
  validate({ params: s.imageParamSchema }),
  asyncHandler(async (req, res) => {
    await service.deleteImage(req.auth, req.params.id, req.params.imageId, req);
    res.status(204).send();
  })
);

router.get("/", manage, validate({ query: s.listQrQuerySchema }), ok((req) => service.listQrCodes(req.auth.companyId, req.query.machineId)));
router.post("/", manage, validate({ body: s.createQrBodySchema }), ok((req) => service.createQrCode(req.auth, req.body, req), 201));
router.get("/:id", manage, byId, ok((req) => service.getQrCode(req.auth.companyId, req.params.id)));
router.post("/:id/revoke", manage, byId, ok((req) => service.revokeQrCode(req.auth, req.params.id, req)));
router.post("/:id/rotate", manage, byId, ok((req) => service.rotateQrCode(req.auth, req.params.id, req), 201));

module.exports = router;
module.exports.sendImage = sendImage;
