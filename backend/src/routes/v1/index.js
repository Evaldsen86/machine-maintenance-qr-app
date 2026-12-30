const express = require("express");
const publicRoutes = require("./public.routes");
const authRoutes = require("./auth.routes");
const companyRoutes = require("./companies.routes");
const userRoutes = require("./users.routes");
const roleRoutes = require("./roles.routes");
const machineRoutes = require("./machines.routes");
const qrCodesRoutes = require("./qrCodes.routes");
const timeEntriesRoutes = require("./timeEntries.routes");
const taskRoutes = require("./tasks.routes");
const notificationSettingsRoutes = require("./notificationSettings.routes");
const emailOutboxRoutes = require("./emailOutbox.routes");
const { automationRouter, notificationsRouter } = require("./automation.routes");
const internalJobsRoutes = require("./internalJobs.routes");

const router = express.Router();

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "Phase 6A API is running" });
});

router.use("/public", publicRoutes);
router.use("/auth", authRoutes);
router.use("/companies", companyRoutes);
router.use("/users", userRoutes);
router.use("/roles", roleRoutes);
router.use("/machines", machineRoutes);
router.use("/qr-codes", qrCodesRoutes);
router.use("/time-entries", timeEntriesRoutes);
router.use("/tasks", taskRoutes);
router.use("/notification-settings", notificationSettingsRoutes);
router.use("/email-outbox", emailOutboxRoutes);
router.use("/automation", automationRouter);
router.use("/notifications", notificationsRouter);
router.use("/internal/jobs", internalJobsRoutes);

module.exports = router;
