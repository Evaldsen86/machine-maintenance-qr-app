const express = require("express");
const { prisma } = require("../../lib/prisma");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { ApiError } = require("../../utils/apiError");
const publicRoutes = require("./public.routes");
const authRoutes = require("./auth.routes");
const companyRoutes = require("./companies.routes");
const userRoutes = require("./users.routes");
const roleRoutes = require("./roles.routes");
const machineRoutes = require("./machines.routes");
const qrCodesRoutes = require("./qrCodes.routes");
const timeEntriesRoutes = require("./timeEntries.routes");
const taskRoutes = require("./tasks.routes");
const customerRoutes = require("./customers.routes");
const projectRoutes = require("./projects.routes");
const workOrderRoutes = require("./workOrders.routes");
const rateRoutes = require("./rates.routes");
const { payrollPeriodRoutes, payrollExportRoutes } = require("./payroll.routes");
const inventoryRoutes = require("./inventory.routes");
const { invoiceRoutes, billingRoutes } = require("./invoices.routes");
const adjustmentRoutes = require("./adjustments.routes");
const notificationSettingsRoutes = require("./notificationSettings.routes");
const emailOutboxRoutes = require("./emailOutbox.routes");
const { automationRouter, notificationsRouter } = require("./automation.routes");
const internalJobsRoutes = require("./internalJobs.routes");
const auditLogsRoutes = require("./auditLogs.routes");

const router = express.Router();

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "Phase 6A API is running" });
});

router.get(
  "/ready",
  asyncHandler(async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      await prisma.$queryRaw`SELECT 1 FROM "_prisma_migrations" LIMIT 1`;
    } catch {
      throw new ApiError(503, "Database is not ready");
    }
    res.json({ success: true, data: { database: "ok" } });
  })
);

router.use("/public", publicRoutes);
router.use("/auth", authRoutes);
router.use("/companies", companyRoutes);
router.use("/users", userRoutes);
router.use("/roles", roleRoutes);
router.use("/machines", machineRoutes);
router.use("/qr-codes", qrCodesRoutes);
router.use("/time-entries", timeEntriesRoutes);
router.use("/tasks", taskRoutes);
router.use("/customers", customerRoutes);
router.use("/projects", projectRoutes);
router.use("/work-orders", workOrderRoutes);
router.use("/rates", rateRoutes);
router.use("/payroll-periods", payrollPeriodRoutes);
router.use("/payroll-exports", payrollExportRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/invoices", invoiceRoutes);
router.use("/billing", billingRoutes);
router.use("/financial-adjustments", adjustmentRoutes);
router.use("/notification-settings", notificationSettingsRoutes);
router.use("/email-outbox", emailOutboxRoutes);
router.use("/automation", automationRouter);
router.use("/notifications", notificationsRouter);
router.use("/internal/jobs", internalJobsRoutes);
router.use("/audit-logs", auditLogsRoutes);

module.exports = router;
