# Automation Engine Design

**Status: First slice implemented (see below). Everything else is design only unless marked as existing.**

## Implemented: first slice

Code: `backend/src/jobs/`, `backend/src/automation/`, `backend/src/routes/v1/automation.routes.js`, `src/pages/Automation.tsx`, `src/components/NotificationBell.tsx`. Migration `20261230120000_jobs_and_automation`.

- **Worker:** `npm run worker` (or the `worker` service in `docker-compose.yml`); `npm run worker:once` in `backend/` drains the queue. `Job`, `JobSchedule` and a per-attempt `JobAttempt` history. Backoff starts at 30 seconds and doubles. Settings are listed in `backend/.env.example`.
- **`workshop.timer_running`:** checks every 15 minutes by default for `status = active` and `endTime IS NULL` after 10 hours. Notifies the owner. Optional escalation steps go to leaders or admins `afterHours` later, through a delayed `automation.escalate` job and the regular check.
- **`workshop.approval_pending`:** daily at 08:00 company time by default for `submitted` entries waiting over 48 hours. Each approver gets one digest of newly due entries. Each submission is reminded once per recipient.
- **Schedules:** interval, daily or weekdays. Cron support is limited to `M H * * DOW`.
- **Resolution:** `timeEntryService` withdraws unsent mail and hides notifications in the same transaction. The dispatcher rechecks rule, entry and recipient before sending.
- **Permissions:** admins manage, leaders read. Recipients are internal users only; leader-targeted steps fall back to admins.
- **API:** as in section 6, plus `GET /automation/status`, `PUT /automation/timezone` and `GET /automation/deliveries`. Capabilities in `accessControl.js` replace `requirePermission`, so users with the `admin` role are covered.
- **Limits:** 500 deliveries per run; five consecutive dead runs pause the rule and notify admins. Finished jobs and empty executions are pruned after 30 days.

Differences from the full design:

- One rule per type and company. No `DomainEvent`, event triggers, templates, responsible user or action config.
- The immediate `time_entry_submitted` notification stays on `CompanyNotificationSetting`. The approval reminder is a separate, delayed message and only borrows that setting's internal recipients as a default.
- Deduplication for digests is per entry, so a later run never repeats an entry.
- Optional links (`jobScheduleId`, `emailOutboxId`, `notificationId`, `recipientUserId`) have no foreign key; required links are composite.
- The UI is its own page, `/automation`. There is no API-backed time screen yet, so reminders link to the app without a direct action.

Related: [Email service](EMAIL_SERVICE_DESIGN.md), [Self-hosted architecture](SELF_HOSTED_ARCHITECTURE.md), [Reminders design](REMINDERS_DESIGN.md), [Existing email notifications](EMAIL_NOTIFICATIONS.md), [KPI roadmap](KPI_ROADMAP.md), [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md), [Rental management](RENTAL_MANAGEMENT_DESIGN.md), [Recurring billing](RECURRING_BILLING_DESIGN.md), [AI integration](AI_INTEGRATION_ARCHITECTURE.md).

## 1. Purpose and principles

The engine runs company-configured rules on the server: when an event occurs or a schedule fires, it finds matching records and notifies people, escalates, or asks a domain service for a bounded action.

- **Deterministic.** Each rule type is code in a registry with a fixed query, an allowlist of conditions and fixed actions. The same inputs and clock give the same result. No AI is involved in evaluation or delivery. An `AssistantProposal` may suggest a rule change, which a user with `automation:manage` must accept.
- **Off by default.** A rule cannot be enabled until its data prerequisites exist on the server.
- **Domain services own business state.** The engine never approves time, finalizes invoices, exports payroll or places purchase orders. Automatic work orders go through the maintenance service, and recurring billing stays owned by the billing engine.
- **External messages need approval** by default, through the email service.

### Existing foundation

| Existing piece | Relevance |
|---|---|
| `CompanyNotificationSetting`, `backend/src/services/notificationSettingsService.js` | Per-company enabled flag, recipient JSON, unused `reminderConfig` |
| `backend/src/email/recipientResolver.js` | Tenant-safe expansion of users, roles and external addresses |
| `backend/src/email/notificationService.js` | Only hook today: `time_entry_submitted`, called after commit; errors are logged and lost |
| `EmailOutbox`, `backend/src/jobs/processEmailOutbox.js` | Delivery queue with idempotency keys; the CLI has no scheduler of its own |
| `src/pages/Settings.tsx` | Reminder, interval and channel settings live in React state; save handlers only show a toast |
| `Task`, `Offer`, `InventoryPart` in `database/prisma/schema.prisma` | Tables exist, but operational data is still mostly in the browser |

## 2. Data model

Every model has a UUID `id`, `companyId`, `createdAt`, `updatedAt` and composite `(companyId, id)` foreign keys. Instants are UTC; business dates are `Date` values in `Company.timezone`.

### AutomationRule

| Field | Meaning |
|---|---|
| `ruleType`, `name` | Key from the catalogue and a display name |
| `enabled` | Boolean, default `false` |
| `trigger` | `event`, `schedule`, or `event_and_schedule`, limited to what the rule type supports |
| `schedule` | Frequency (hourly, daily, weekdays, weekly, monthly), local time, weekday or day of month; stored as `cron` or `intervalSeconds` on a linked `JobSchedule` |
| `conditions` | Validated JSON: thresholds, offsets and allowlisted filters such as priority, customer, location or equipment type |
| `recipientConfig` | Existing `{ userIds, roleCodes, externalEmails }` plus `relations` such as `assignee`, `responsible`, `entry_owner`, `customer_contact`, `supplier_contact` |
| `emailEnabled`, `emailTemplateId` | Email channel and optional company `EmailTemplate`; null uses the built-in template |
| `inAppEnabled`, `inAppSeverity` | In-app channel and severity (`info`, `warning`, `critical`) |
| `deliveryMode` | `individual` or `digest` (one message per recipient per run) |
| `responsibleMode`, `responsibleUserId` | A fixed user or the entity's responsible user; the fixed user is the fallback |
| `escalation` | Ordered steps: `{ afterHours, recipientConfig, severity }`, at most three |
| `retryPolicy` | `{ maxAttempts }` within system limits, copied to the `Job` |
| `actionConfig` | Type-specific options, e.g. create work order, require approval |
| `version`, `archivedAt` | Incremented on each edit; archived rules keep history |

Unique `(companyId, ruleType, name)`. Multiple rules of one type are allowed so that, for example, critical work can have its own thresholds.

### AutomationExecution

One row per rule run: `ruleId`, `ruleVersion`, `ruleSnapshot`, `jobId`, `triggerKind` (`event`, `schedule`, `manual`, `escalation`), `domainEventId`, `scheduledFor`, `dedupKey`, `status` (`queued`, `running`, `succeeded`, `partial`, `failed`, `skipped`), `startedAt`, `finishedAt`, `attemptCount`, `matchedCount`, `deliveredCount`, `skippedCount`, `result` (counts and skip reasons) and `lastError`. Unique `(companyId, dedupKey)`. Event runs with no match may be pruned early.

### AutomationDelivery

One row per matched subject, step and recipient: `executionId`, `ruleId`, `entityType`, `entityId`, `occurrenceKey`, `step` (`initial` or `escalation_1..3`), `channel` (`in_app`, `email`, `action`), `recipientKey`, `recipientUserId`, `responsibleUserId`, `dedupKey`, `status` (`pending`, `awaiting_approval`, `queued`, `delivered`, `failed`, `skipped`, `cancelled`), `attemptCount`, `nextAttemptAt`, `lastError`, `notificationId`, `emailOutboxId`, `resultEntityId`, `resolvedAt`. Unique `(companyId, dedupKey)`. Email status mirrors the linked `EmailOutbox` row.

### Notification

In-app inbox: `userId` (required; one row per user), `type`, `severity`, `title`, `body`, `entityType`, `entityId`, `linkPath` (relative internal path), `dueDate`, `readAt`, `resolvedAt`, `dedupKey`. Unique `(companyId, dedupKey)`.

## 3. Execution flow

1. A `DomainEvent` written in the business transaction, or a due `JobSchedule`, creates a `Job` of type `automation.evaluate`.
2. The worker loads the rule, skips it if disabled, and records the execution.
3. The rule type's query returns candidate subjects with an `occurrenceKey` (for example a due date or `submittedAt`).
4. For each subject, one transaction rechecks state, inserts deliveries with `ON CONFLICT DO NOTHING`, creates `Notification` rows or enqueues email, and writes audit rows.
5. Escalation steps are scheduled as delayed jobs. Each rechecks the subject and cancels if it is resolved.
6. The execution closes as `succeeded`, `partial` or `failed`.

Recipients are resolved at send time. Internal recipients must hold the permission the rule type requires for the content; others are skipped with a recorded reason. Free-form external addresses are refused for finance, payroll and management rules. If nobody remains, the responsible user is notified, then company admins.

## 4. Rule catalogue

"Daily" means a scheduled check at the company's chosen local time. Thresholds are editable defaults. Field descriptions for planned models are requirements on those modules; their owning designs fix the exact names. The last column names the task that supplies the data.

### Maintenance

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `maintenance.service_due` | Daily; `nextDueOn` within `leadDays` (or the rule's override) or today | Active `MaintenancePlan` with `kind = service` (P2-2) |
| `maintenance.lubrication_due` | Daily; lubrication plan due within N days or today | `MaintenancePlan` with `kind = lubrication` (P2-2) |
| `maintenance.equipment_interval` | Daily; plan on installed equipment enters its window | `MaintenancePlan.machineEquipmentId`; usage intervals also need usage readings (P1-4, P2-2) |
| `maintenance.overdue` | Daily; `nextDueOn` before today on an active plan | `MaintenancePlan.nextDueOn`, `active` (P2-2) |
| `maintenance.inspection_due` | Daily; inspection due within N days (default 30) | `MaintenancePlan` with `kind = inspection` (P2-2, P3-3) |
| `maintenance.certificate_expiring` | Daily; 60, 30 and 7 days before expiry and on expiry | `Certificate.expiresOn`, `status` (P3-3) |

### Workshop

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `workshop.task_assigned` | Event: assignee added | `TaskAssignee` or `WorkOrder` assignment through the API (P1-5) |
| `workshop.deadline_approaching` | Daily; open work due within N days (default 1) | Due date and status on `WorkOrder` or `Task` (P1-5) |
| `workshop.task_overdue` | Daily; open work past its due date | Same (P1-5) |
| `workshop.missing_time` | Weekday morning; expected user has no or too little time for the previous working day | `TimeEntry` from the UI; expected working days configured on the rule (P1-7). Absence exclusion needs absence data |
| `workshop.timer_running` | Every 15 minutes; `approvalStatus = running` longer than N hours (default 10) | `TimeEntry.startTime`, `approvalStatus` (P1-6) |
| `workshop.approval_pending` | Event on submit (replaces `time_entry_submitted`) and daily digest of entries waiting over N hours | `TimeEntry.approvalStatus = submitted`, `submittedAt` (P1-6) |
| `workshop.correction_requested` | Event when status becomes `correction_requested`; reminder after N days | `TimeEntry.approvalStatus` and time of the request (P1-6) |
| `workshop.waiting_for_parts` | Daily; waiting for parts longer than N days (default 3) | Waiting status and the time it was entered on `WorkOrder` or `Task` (P1-5) |

### Finance

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `finance.uninvoiced_work_order` | Daily; completed 3, 7 and 14 days ago with open value | `WorkOrder` completion, `BillableItem`, `BillingAllocation` (P1-11, P1-15) |
| `finance.uninvoiced_hours` | Weekly digest of approved hours still `unbilled` or `partially_billed` after N days | `TimeEntry.billingStatus`, time `BillableItem` (P1-6, P1-11) |
| `finance.uninvoiced_materials` | Weekly digest of open material items older than N days | Material `BillableItem`, `BillingAllocation` (P1-10, P1-11) |
| `finance.invoice_approval_pending` | Daily; `Invoice` in `pending_approval` over N days | Extended `Invoice` lifecycle and submission time (P1-11) |
| `finance.recurring_rental_billing` | Event: `BillingRun` finished. Reports drafts ready or errors; the billing engine's own `JobSchedule` starts runs | `BillingRun` status and errors (P3-10). Replaces the `billing_drafts_ready` notification |
| `finance.uninvoiced_rental_period` | Daily; `RentalBillingPeriod.dueDate` N days ago and not yet invoiced | `RentalBillingPeriod`, state derived from `BillingAllocation` (P3-10) |
| `finance.payroll_reminder` | Daily; N days before `PayrollPeriod.periodEnd` with unapproved time, and after it without a finalized `PayrollExport` | `PayrollPeriod`, `PayrollExport.finalizedAt`, `TimeEntry` statuses (P1-9) |

### Customers

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `customer.quote_follow_up` | Daily; `Offer` still `sent` N days after sending and before `validUntil` | Offer API, customer link, sent time (P2-1) |
| `customer.service_reminder` | Daily; customer machine's plan due within N days (default 14) | `MaintenancePlan`, machine-to-`Customer` link, `Customer.email` (P1-5, P2-2) |
| `customer.completion_message` | Event: `WorkOrder` completion approved; message held for approval | `WorkOrder` customer, completion and approval (P1-5) |
| `customer.rental_message` | Rental `DomainEvent` (`rental.confirmed`, `rental.delivered`, `rental.extended`, `rental.off_hire`, `rental.returned`) or daily before planned end; held for approval | `RentalAgreement`, `RentalLine`, `RentalExtension` (P3-1) |

### Suppliers and warehouse

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `purchasing.quote_follow_up` | Daily; supplier quote request unanswered after N days | `Supplier` plus a quote-request stage with sent time, which P3-2 must add |
| `purchasing.po_follow_up` | Daily; `PurchaseOrder` still `ordered` N days after ordering | `PurchaseOrder.status` plus ordered time (P3-2) |
| `purchasing.missing_response` | Daily; response deadline passed with no response recorded by staff | Expected response date and recorded response on the purchasing record (P3-2) |
| `purchasing.delivery_delay` | Daily; `expectedOn` passed and order still `ordered` or `partially_received` | `PurchaseOrder.expectedOn`, `PurchaseOrderLine.receivedQuantity` (P3-2) |
| `warehouse.minimum_stock` | Event on `StockMovement` crossing the minimum, plus daily check | `InventoryPart.quantityInStock`, `minimumStockLevel`, `StockMovement` (P1-10) |
| `warehouse.reorder` | Weekly; suggests reorder quantities for review | Reorder quantity, preferred `Supplier`, open `PurchaseOrderLine` quantities (P3-2) |
| `warehouse.parts_for_scheduled_work` | Daily; work starting within N days has unreserved or short parts | Planned start, required parts and reservations (P1-5, P1-10) |

### Management

| Rule | Trigger | Data prerequisite |
|---|---|---|
| `management.daily_overview` | Weekday morning digest: today's work, overdue work, pending approvals | `WorkOrder`, `TimeEntry` (P1-5, P1-7) |
| `management.weekly_report` | Monday digest for the previous week | Report service (P2-6) |
| `management.kpi_report` | Weekly or monthly; selected KPIs, optionally only on threshold breach | KPI service with `coverage` (P2-6; advanced KPIs P3-7) |
| `management.uninvoiced_summary` | Weekly totals by age and responsible manager | Uninvoiced overview (P1-15) |
| `management.compliance_report` | Monthly; expired and expiring certificates, overdue inspections, maintenance compliance | `Certificate`, inspections, maintenance occurrences (P2-2, P3-3) |

Reports state their period and show "insufficient data" below the coverage threshold, following [KPI_ROADMAP.md](KPI_ROADMAP.md).

## 5. Scheduler and queue

`Job` and `JobSchedule` are defined in [SELF_HOSTED_ARCHITECTURE.md](SELF_HOSTED_ARCHITECTURE.md). The engine uses the single worker `backend/src/jobs/worker.js`.

- **Claiming.** The worker claims due jobs with `FOR UPDATE SKIP LOCKED`, sets a lease and commits before doing work. Long jobs extend the lease. Completion checks the lease owner so a stale worker cannot overwrite a newer attempt.
- **Scheduling.** Advancing `JobSchedule` and inserting the `Job` happen in one transaction.
- **History.** `AutomationExecution` and `AutomationDelivery` outlive pruned jobs.
- **Retries.** Jobs use the worker's exponential backoff with jitter, default 3 attempts. Validation and permission errors are permanent. Email retries belong to the outbox only, so the two layers do not multiply.
- **Deduplication.** Execution key: rule + scheduled slot or event id. Delivery key: rule + entity + occurrence + step + channel + recipient. Recurring conditions such as low stock use the id of the crossing event, so one episode notifies once. Digests key on rule + recipient + slot.
- **Failure handling.** One failing subject does not roll back others. Exhausted jobs go to a dead state, notify the responsible user and can be retried manually. Repeated failures pause the rule and alert admins. A per-run cap on deliveries stops runaway sends.
- **Audit.** `recordAuditLog({ tx, ... })` from `backend/src/services/auditLogService.js` records rule changes, manual runs, retries, actions taken and dead jobs in the same transaction. System actions use a null actor and put the rule and execution ids in `details`.
- **Isolation.** Handlers take `companyId` from the job row and filter every query on it. Suspended companies are skipped. A per-company concurrency limit keeps one tenant from starving others.
- **Time.** Instants are stored in UTC. Schedules are evaluated in `Company.timezone` (IANA). A nonexistent local time runs at the next valid instant; a repeated one runs once. Changing the zone recomputes next runs. `Company.timezone` is nullable with default `UTC` today, so enabling a scheduled rule requires an explicit zone.
- **Restart recovery.** On start and periodically, expired leases return to the queue. Automation schedules use `catchUpPolicy = run_once`, so downtime produces a single catch-up run. State-based checks then catch up naturally; stale event notifications expire. `SIGTERM` stops claiming and lets current jobs finish.
- **Monitoring.** Alert when the worker heartbeat is stale, the oldest due job is late, or dead jobs appear.

## 6. API and UI

All routes are under `/api/v1`, return `{ success, data }` and use `requirePermission`.

| Route | Permission |
|---|---|
| `GET /automation/catalogue`, `GET /automation/rules`, `GET /automation/executions` | `automation:read` |
| `POST /automation/rules`, `PATCH /automation/rules/:id`, `POST /automation/rules/:id/dry-run` | `automation:manage` |
| `POST /automation/rules/:id/run`, `POST /automation/deliveries/:id/retry` | `automation:manage` |
| `GET /notifications`, `PATCH /notifications/:id/read` | Authenticated owner of the row |

Managing a rule also requires read access to its domain. Execution details hide content the viewer may not see. The UI replaces the placeholder notification cards in `src/pages/Settings.tsx` with a rule list grouped by category, a dry-run preview and a history view. A bell in `src/components/Navbar.tsx` shows unread notifications.

Migration: copy each `time_entry_submitted` setting into a `workshop.approval_pending` rule and switch the hook in `backend/src/services/timeEntryService.js` in the same release, so only one path sends. The same applies to `billing_drafts_ready`. Reminders built earlier under P1-15 and P2-2 should use the same dedup keys and move onto the engine.

## 7. Mapping from REMINDERS_DESIGN.md

| [REMINDERS_DESIGN.md](REMINDERS_DESIGN.md) | This design |
|---|---|
| `company_notification_settings` boolean columns | `enabled` on separate service and lubrication rules |
| `days_before_deadline` | `MaintenancePlan.leadDays`, with an optional rule override in `conditions` |
| Service and lubrication intervals, `company_equipment_lubrication_intervals` | Defaults owned by maintenance (P2-2) and applied to `MaintenancePlan`; the engine only reads due dates |
| `company_reminder_recipients` | `AutomationRule.recipientConfig` |
| `maintenance_schedules` | `MaintenancePlan` |
| `notifications` | `Notification`; the company-wide null user becomes one row per recipient |
| `reminder_delivery_log` | `AutomationDelivery`; `delivery_kind` and `due_date` form `occurrenceKey` |
| Daily cron and `runReminders.js` | `JobSchedule`, `Job`, `worker.js` |
| `auto_create_tasks`, channel `task` | `actionConfig` calling the maintenance service, which guarantees one work order per occurrence |
| "Escalate overdue" | `escalation` steps |
| Email in a later phase | Available from the start through the existing outbox |
| `/api/notifications` | `/api/v1/notifications` |
| Fixed `Europe/Copenhagen` | `Company.timezone` |

The original upcoming window includes today, overlapping `due`. Here upcoming ends the day before. Its goals, once-per-occurrence default, test cases and 25-hour alert for daily rules are kept. SMS and push remain out of scope.

## 8. Testing

Unit tests per rule type with a fixed clock, including daylight-saving changes. Integration tests on PostgreSQL for duplicate events, concurrent workers, crash mid-run, escalation after resolution, cross-company isolation and recipient permission filtering.

## 9. Open owner decisions

- Which roles get `automation:read` and `automation:manage`. Proposal: admin both, leader read.
- Default thresholds, send times and whether weekends count.
- Whether any customer or supplier message may skip approval.
- Whether automatic work orders are assigned or left in a pool.
- How long execution and notification history is kept.
- Whether per-user opt-out is needed.

## 10. Implementation tasks

- P2-10 Automation engine core
- P2-11 Automation rule catalogue
- Dependencies: P1-2, P1-3, P1-13, P1-14, P1-18, P2-12
- Data prerequisites: P1-4, P1-5, P1-6, P1-7, P1-9, P1-10, P1-11, P1-15, P2-1, P2-2, P2-6, P3-1, P3-2, P3-3, P3-7, P3-10
