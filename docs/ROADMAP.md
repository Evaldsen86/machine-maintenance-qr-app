# Product & Technical Roadmap — Maskiina.gl

**Last updated:** December 2026. This replaces the July 2026 phases A–E. Estimates and acceptance criteria are in [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).

## Priority order

| # | Step | Status | Tasks | Design |
|---|---|---|---|---|
| 1 | Public QR access | Implemented | – | [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md) |
| 2 | Critical authentication | P1-1 and P1-2 done; P0-2 and P1-3 remain | P0-2, P1-1, P1-2, P1-3 | [DEVELOPER_HANDOVER.md](DEVELOPER_HANDOVER.md) |
| 3 | Self-hosted foundation | P0-5, P0-6 and local P0-7 implemented; P0-2 still blocks plain `prisma migrate deploy` | P0-5, P0-6, P0-7, P1-18 | [SELF_HOSTED_ARCHITECTURE.md](SELF_HOSTED_ARCHITECTURE.md) |
| 4 | Supabase removal | Design | P1-19 | [SUPABASE_REMOVAL_PLAN.md](SUPABASE_REMOVAL_PLAN.md) |
| 5 | Core data to PostgreSQL | Design | P1-4, P1-5, P1-7, P1-10, P1-13, P1-16, P1-17, P2-2, P2-3 | [TIME_REGISTRATION_MIGRATION_PLAN.md](TIME_REGISTRATION_MIGRATION_PLAN.md), [INTERNAL_PILOT_PLAN.md](INTERNAL_PILOT_PLAN.md) |
| 6 | Financial separation and traceability | Design | P1-6, P1-8, P1-9, P1-11, P1-12, P1-15, P2-1, P2-5 | [FINANCIAL_TRACEABILITY_DESIGN.md](FINANCIAL_TRACEABILITY_DESIGN.md) |
| 7 | Rental | Design | P3-1, P3-8, P3-9 | [RENTAL_MANAGEMENT_DESIGN.md](RENTAL_MANAGEMENT_DESIGN.md) |
| 8 | Recurring billing | Design | P3-10, P3-11 | [RECURRING_BILLING_DESIGN.md](RECURRING_BILLING_DESIGN.md) |
| 9 | Automation and email | Design | P1-14, P2-10, P2-11, P2-12 | [AUTOMATION_ENGINE_DESIGN.md](AUTOMATION_ENGINE_DESIGN.md), [EMAIL_SERVICE_DESIGN.md](EMAIL_SERVICE_DESIGN.md) |
| 10 | AI assistants | Design | P2-6, P3-5, P3-6 | [AI_INTEGRATION_ARCHITECTURE.md](AI_INTEGRATION_ARCHITECTURE.md) |

**Ordering notes**

- The owner should rotate the exposed password now.
- P0-2 (migration repair) blocks every later database step.
- Do P1-6 before moving time registration to the API in P1-7.
- P1-14, most of P1-18 and a first slice of P2-10 (time reminders) are implemented.
- P2-13 (UX) runs alongside steps 5–7.
- Commercial launch also needs P2-4, P2-7, P2-8 and P2-9. Purchasing (P3-2), compliance (P3-3), e-learning (P3-4) and analytics (P3-7) are unscheduled.

## Shared model index

| Models | Defined in |
|---|---|
| `CompanyPublicQrSetting`, `MachinePublicProfile`, `MachinePublicImage` (implemented) | [Public QR](PUBLIC_QR_ACCESS_DESIGN.md) |
| `Job`, `JobSchedule`, `DomainEvent`, `MachineEquipment`, `StoredFile`, `DocumentLink`, `StockMovement`, `Supplier`, `PurchaseOrder`, `MaintenancePlan`, `Certificate` | [Architecture](SELF_HOSTED_ARCHITECTURE.md) |
| `Project`, `WorkOrder`, `BillableItem`, `Invoice`, `InvoiceLine`, `BillingAllocation`, `NumberSequence`, `IdempotencyKey`, `FinancialAdjustment`, `PayrollPeriod`, `RateCard` | [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md) |
| `RentalAgreement`, `RentalLine`, `RentalRate`, `RentalCharge` and related | [Rental](RENTAL_MANAGEMENT_DESIGN.md) |
| `RentalBillingPeriod`, `BillingRun`, `AccountingConnection`, `AccountingSyncJob` | [Recurring billing](RECURRING_BILLING_DESIGN.md) |
| `AutomationRule`, `AutomationExecution`, `AutomationDelivery`, `Notification` | [Automation](AUTOMATION_ENGINE_DESIGN.md) |
| `EmailOutbox`, `CompanyEmailSender`, `EmailTemplate`, `EmailFollowUp` | [Email](EMAIL_SERVICE_DESIGN.md) |
| `AiSettings`, `AssistantConversation`, `AssistantProposal`, `AssistantToolCall` | [AI](AI_INTEGRATION_ARCHITECTURE.md) |

## UX review

Status: review and recommendations only (P2-13). Findings refer to the prototype screens, which now run in demo mode. Apply the recommendations as each module moves to the API.

### Cross-cutting findings

- **Scattered access rules.** `src/App.tsx`, `src/components/Navbar.tsx`, `src/utils/rolePermissions.ts`, `src/pages/MachineDetail.tsx` and `src/components/dashboard/TaskWorkflow.tsx` each hardcode role lists. Drive menus, routes and buttons from one permission map fed by the API (P1-2), and enforce the same rules on the server.
- **Inconsistent navigation.** `Navbar.tsx` defines mobile and desktop menus separately. E-Learning appears only on mobile. Generate both from one list and use one product name.
- **Overloaded dashboard.** `src/pages/Dashboard.tsx` opens on the machine grid for everyone, below a banner and four static counters, with up to seven tabs. Replace it with a short role-based home. Merge Grid and Kort into one machine view, and Opgaver and Kalender into one work view.
- **Duplicate machine content.** `src/components/machine/MachineDetailTabs.tsx` has an Opgaver tab, and `src/components/ServiceHistory.tsx` nests another Opgaver tab with different create permissions. Use three tabs: Work, History (service and lubrication) and Information (documents, oils, technical data).
- **Long machine page.** `MachineDetail.tsx` stacks media, overview, timer, tabs, offers and finally the actions in `MachineInfoCards.tsx`. Put the primary action and an overflow menu for print, QR, share and edit in the header.
- **Misleading placeholders.** In `src/pages/Settings.tsx` most notification saves only show a toast and the export downloads dummy data. Hide features that have no backend.

### Public visitor

- The dedicated public QR page ([PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md)) is a single read-only page without internal navigation. Keep it that way, and keep company defaults narrow so admins publish deliberately.

### Technician (`technician`, `mechanic`, `blacksmith`)

- Land on "My work today" with the next job, a visible running timer and one-tap QR scanning on mobile.
- Time can be started in both `TaskWorkflow.tsx` and `src/components/machine/TimeTracking.tsx`. Offer one timer flow tied to the job.
- `canTakeTask` in `TaskWorkflow.tsx` omits `blacksmith`, and `MachineOverview.tsx` limits service info edits to `mechanic` and admin. Align these through permissions.
- `src/pages/TimeRegistration.tsx` shows technicians the Medarbejdere and Arkiv tabs. Give them one list of their own hours with corrections first.
- Move `LubricationForm` next to the lubrication history and open entry forms on demand.

### Workshop manager (`leader`)

- Land on exceptions: unassigned and overdue work, work waiting for parts, and time awaiting approval.
- `ManagerOverview.tsx` and `TechnicianTaskList.tsx` both group tasks by technician. Combine them into one planning board with a calendar toggle.
- `TaskWorkflow.tsx` reserves task approval for admins, while leaders approve time. Let the owner decide who approves completed work.

### Warehouse (`lagermand`)

- Land on low stock and parts needed for upcoming work.
- Reduce the six tabs in `src/pages/Inventory.tsx` to Stock (with a location grouping), Movements and Stocktake. Make direct sale and import actions.
- Show purchase value, margin and invoices only with a finance or cost permission. The "Til tilbud" button in `src/pages/Invoices.tsx` leads this role to a tab it cannot open.

### Technical manager

- No dedicated role exists; cover it with `leader` plus maintenance and compliance permissions.
- Provide one maintenance view of upcoming and overdue service, inspections and expiring certificates, filterable by machine and equipment.
- Move service and lubrication intervals out of notification settings and into maintenance plans. Keep staff certificates, now on `src/pages/Profile.tsx`, reachable here.

### Finance (`finance`)

- The role is new in P1-2. The demo guard on `/invoices` and `/arkiv` admits `admin`, `leader` and `lagermand`, and `canRegisterTime` would shut finance out of time data.
- Create one Finance area: uninvoiced work, invoices awaiting approval, all invoices and payroll. Later add rental billing there.
- Fold `src/pages/Archive.tsx` into status filters on the invoice and quote lists.
- Move invoice creation out of `TaskWorkflow.tsx` and payroll administration out of `Profile.tsx`, leaving employees a read-only view of their own hours.

### Company admin

- Group administration under one Settings entry: company, users and roles, machines and QR, automation, email, and data export.
- Remove the Brugere tab in `Settings.tsx`, which only links to `/user-management`, and the repeated toggles in its general notification dialog.
- Keep one way to add machines (`Dashboard.tsx` dialog or `/add-machine`) and replace permanent deletion on each card with archiving.
- Show failed automations and emails on the admin home.

### Suggested order

1. Permission-based navigation and route guards, and removal of placeholders.
2. Role-based home pages and the simplified machine page.
3. Consolidated work, warehouse, finance and settings areas as their backend modules arrive.

## Changing this roadmap

Add or update a design document under `docs/`, link it here and record the work in [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).
