const express = require("express");
const { asyncHandler } = require("../../middleware/asyncHandler");
const { requireAuth } = require("../../middleware/auth");
const { requireTenant } = require("../../middleware/tenant");
const { requireCapability } = require("../../middleware/authorize");
const { validate } = require("../../middleware/validate");
const { uuidParamSchema: params } = require("../../validators/common");
const s = require("../../validators/automationSchemas");
const svc = require("../../automation/automationService");

const read = requireCapability("readAutomation");
const manage = requireCapability("manageAutomation");
const reply = (fn, status = 200) => asyncHandler(async (req, res) => res.status(status).json({ success: true, data: await fn(req) }));

const automationRouter = express.Router();
automationRouter.use(requireAuth, requireTenant);
automationRouter.get("/catalogue", read, reply(() => svc.catalogue()));
automationRouter.get("/status", read, reply((r) => svc.getStatus(r.auth)));
automationRouter.put("/timezone", manage, validate({ body: s.timezoneSchema }), reply((r) => svc.setTimezone(r.auth, r.body.timezone, r)));
automationRouter.get("/rules", read, reply((r) => svc.listRules(r.auth)));
automationRouter.post("/rules", manage, validate({ body: s.createRuleSchema }), reply((r) => svc.createRule(r.auth, r.body, r), 201));
automationRouter.patch("/rules/:id", manage, validate({ params, body: s.updateRuleSchema }), reply((r) => svc.updateRule(r.auth, r.params.id, r.body, r)));
automationRouter.post("/rules/:id/run", manage, validate({ params }), reply((r) => svc.runNow(r.auth, r.params.id, r), 202));
automationRouter.post("/rules/:id/dry-run", manage, validate({ params }), reply((r) => svc.dryRun(r.auth, r.params.id)));
automationRouter.get("/executions", read, validate({ query: s.listQuerySchema }), reply((r) => svc.listExecutions(r.auth, r.query)));
automationRouter.get("/deliveries", read, validate({ query: s.listQuerySchema }), reply((r) => svc.listDeliveries(r.auth, r.query)));
automationRouter.post("/deliveries/:id/retry", manage, validate({ params }), reply((r) => svc.retryDelivery(r.auth, r.params.id, r)));

const notificationsRouter = express.Router();
notificationsRouter.use(requireAuth, requireTenant);
notificationsRouter.get("/", validate({ query: s.notificationsQuerySchema }), reply((r) => svc.listNotifications(r.auth, r.query)));
notificationsRouter.patch("/:id/read", validate({ params }), reply((r) => svc.markRead(r.auth, r.params.id, r)));

module.exports = { automationRouter, notificationsRouter };
