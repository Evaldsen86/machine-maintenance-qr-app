const crypto = require("crypto");
const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { processEmailOutbox } = require("../../email/emailDispatcher");
const env = require("../../config/env");
const { ApiError } = require("../../utils/apiError");

const router = express.Router();

const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
const secretMatches = (given) =>
  Boolean(env.email.jobSecret) && typeof given === "string" && crypto.timingSafeEqual(digest(given), digest(env.email.jobSecret));

router.post(
  "/process-email-outbox",
  asyncHandler(async (req, res) => {
    const secret = req.get("x-email-job-secret") || req.body?.secret;
    if (!secretMatches(secret)) {
      throw new ApiError(401, "Invalid job secret");
    }
    const result = await processEmailOutbox(Number(req.body?.limit) || 50);
    res.json({ success: true, data: result });
  })
);

module.exports = router;
