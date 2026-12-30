const express = require("express");
const env = require("../../config/env");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { createRateLimiter } = require("../../middleware/rateLimit");
const { ApiError } = require("../../utils/apiError");
const service = require("../../services/publicQrService");
const { sendImage } = require("./qrCodes.routes");

// Anonymous, read-only. Authorization headers are ignored here on purpose.
const router = express.Router();

router.use((_req, res, next) => {
  res.set("X-Robots-Tag", "noindex, nofollow");
  next();
});
router.use(createRateLimiter({ windowMs: 60_000, max: env.publicQrRateLimit }));

router.get(
  "/qr/:token",
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await service.getPublicMachine(req.params.token) });
  })
);

router.get(
  "/qr/:token/images/:imageId",
  asyncHandler(async (req, res) => {
    sendImage(res, await service.getPublicImage(req.params.token, req.params.imageId));
  })
);

router.use((_req, _res, next) => next(new ApiError(404, "Not found")));

// Never expose internals on the anonymous surface, whatever NODE_ENV is.
router.use((err, _req, res, _next) => {
  const status = err instanceof ApiError ? err.statusCode : err instanceof URIError ? 404 : 500;
  if (status === 500) console.error("Public QR error:", err.code || err.name);
  const message = status === 429 ? "Too many requests" : status === 500 ? "Internal server error" : "Not found";
  res.status(status).json({ success: false, message });
});

module.exports = router;
