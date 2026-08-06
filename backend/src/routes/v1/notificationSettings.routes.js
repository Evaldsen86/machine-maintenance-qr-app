const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { validate } = require("../../middleware/validate");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireAdmin } = require("../../middleware/authorize");
const {
  notificationTypeParamSchema,
  upsertNotificationSettingBodySchema,
} = require("../../validators/notificationSchemas");
const notificationSettingsService = require("../../services/notificationSettingsService");

const router = express.Router();

router.use(requireAuth, requireTenant, requireAdmin);

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const data = await notificationSettingsService.listSettings(req.auth);
    res.json({ success: true, data });
  })
);

router.get(
  "/:type",
  validate({ params: notificationTypeParamSchema }),
  asyncHandler(async (req, res) => {
    const data = await notificationSettingsService.getSetting(
      req.auth.companyId,
      req.params.type
    );
    res.json({ success: true, data });
  })
);

router.put(
  "/:type",
  validate({
    params: notificationTypeParamSchema,
    body: upsertNotificationSettingBodySchema,
  }),
  asyncHandler(async (req, res) => {
    const data = await notificationSettingsService.upsertSetting(
      req.auth,
      req.params.type,
      req.body,
      req
    );
    res.json({ success: true, data });
  })
);

module.exports = router;
