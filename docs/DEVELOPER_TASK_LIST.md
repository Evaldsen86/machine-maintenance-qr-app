# Developer Task List

**Estimates, not verified findings.** Hours are rough ranges for one experienced developer, including tests and review. They exclude waiting time, third-party fees and major rework. Dependencies refer to task IDs below.

## Summary

| Priority | Meaning | Tasks | Estimated hours |
|---|---|---|---|
| P0 | Critical blockers | 7 | 37–67 |
| P1 | Required for internal pilot | 17 | 286–480 |
| P2 | Required for commercial launch | 9 | 166–284 |
| P3 | Future functionality | 7 | 265–454 |
| | **Total** | 40 | **754–1285** |

P0 and P1 together are the cost of reaching an internal pilot on PostgreSQL. A narrower pilot limited to time registration and payroll could defer P1-10, P1-11 and P1-15.

## P0: Critical blockers

### P0-1 Remove hardcoded credentials and rotate them

Delete the hardcoded admin login and the published password. Rotate that password wherever it is reused. Decide whether the repository should be private.

- **Affected files:** `src/hooks/useAuth.tsx`, `src/pages/Index.tsx`, `TEST_CREDENTIALS.md`, `PREVIEW_WITHOUT_ADMIN.md`
- **Dependencies:** Owner decision; demo login via mock users remains
- **Acceptance criteria:** No real-looking credential remains in the tree; owner confirms rotation
- **Estimate:** 2–4 hours
- **Complexity:** Low
- **Risks:** History keeps the old value, so rotation is mandatory

### P0-2 Repair the initial Prisma migration

Remove the UTF-8 BOM that makes `prisma migrate deploy` fail on an empty database, after checking whether any database has applied it.

- **Affected files:** `database/prisma/migrations/20250701120000_phase6a_init/migration.sql`
- **Dependencies:** Owner approval to touch an existing migration
- **Acceptance criteria:** `npm run prisma:migrate:deploy` succeeds on an empty DB and `prisma migrate diff` reports no drift
- **Estimate:** 2–5 hours
- **Complexity:** Low
- **Risks:** Checksum mismatch if an existing database applied a different version

### P0-3 Disable mock fallback when the API is in use

Put mock login behind an explicit demo flag and never fall back after an API error. Validate restored sessions with a `/auth/me` endpoint and map all backend roles.

- **Affected files:** `src/hooks/useAuth.tsx`, `src/lib/apiClient.ts`, `backend/src/routes/v1/auth.routes.js`
- **Dependencies:** None
- **Acceptance criteria:** A failed API login never opens a local session; production builds contain no mock login
- **Estimate:** 4–8 hours
- **Complexity:** Low
- **Risks:** Breaks the demo if the flag is not set for demo builds

### P0-4 Harden seed and secrets

Refuse default seed passwords and placeholder JWT/job secrets in production; do not reset passwords on rerun.

- **Affected files:** `backend/src/scripts/seed.js`, `backend/src/config/env.js`, `.env.example`, `backend/.env.example`
- **Dependencies:** None
- **Acceptance criteria:** Startup and seed fail fast on weak or default secrets
- **Estimate:** 3–6 hours
- **Complexity:** Low
- **Risks:** Existing tests rely on the default seed password

### P0-5 Make Docker Compose run the v1 stack

Start `src/server.js`, include the Prisma schema and generated client, add a migration step, serve the SPA with fallback, keep the `/api` prefix, add TLS, `.dockerignore`, healthchecks and stop publishing DB ports.

- **Affected files:** `docker-compose.yml`, `backend/Dockerfile`, `Dockerfile`, `docker/nginx.conf`
- **Dependencies:** P0-2
- **Acceptance criteria:** `docker compose up` on a clean host serves the UI over HTTPS and `/api/v1/health` through nginx
- **Estimate:** 12–20 hours
- **Complexity:** Medium
- **Risks:** Untested in this review because Docker was unavailable

### P0-6 CI with real checks

Replace the Vercel/Supabase workflow with lint, typecheck, build and PostgreSQL integration tests. Fix the ESLint setup and point typechecking at `tsconfig.app.json`.

- **Affected files:** `.github/workflows/deploy.yml`, `package.json`, `eslint.config.js`
- **Dependencies:** P0-2
- **Acceptance criteria:** Every PR runs build, lint and `npm run test:db`; skipped DB tests fail CI
- **Estimate:** 6–10 hours
- **Complexity:** Low
- **Risks:** 202 existing type errors must be fixed or ratcheted

### P0-7 Backup and tested restore

Nightly encrypted off-site `pg_dump` plus file backups, retention, monitoring and a documented restore drill.

- **Affected files:** `scripts/` (new), `docker-compose.yml`, `docs/BACKUP_AND_RESTORE.md`
- **Dependencies:** P0-5
- **Acceptance criteria:** A restore into a fresh database succeeds and matches row counts
- **Estimate:** 8–14 hours
- **Complexity:** Medium
- **Risks:** Untested backups; key loss

## P1: Required for internal pilot

### P1-1 Session and auth hardening

Rate-limit login, add refresh/logout, password change and reset, security headers, `trust proxy`, correct error mapping and production logging.

- **Affected files:** `backend/src/app.js`, `backend/src/middleware/*`, `backend/src/routes/v1/auth.routes.js`, `backend/src/utils/jwt.js`
- **Dependencies:** P0-3
- **Acceptance criteria:** Brute force is throttled; logout revokes the session; users are not thrown out after 15 minutes
- **Estimate:** 12–20 hours
- **Complexity:** Medium
- **Risks:** Token storage choice affects CSRF handling

### P1-2 User and role administration

Role assignment API, finance role, last-admin protection, restricted user listing, permission-based checks, and connect the UI.

- **Affected files:** `backend/src/routes/v1/users.routes.js`, `roles.routes.js`, `backend/src/middleware/authorize.js`, `src/pages/UserManagement.tsx`
- **Dependencies:** P1-1
- **Acceptance criteria:** An admin creates a technician who can log in and register time; the last admin cannot be removed
- **Estimate:** 16–26 hours
- **Complexity:** Medium
- **Risks:** Privilege escalation through role codes

### P1-3 Database-level tenant integrity

Composite foreign keys `(companyId, id)` on cross-entity relations; consider row-level security.

- **Affected files:** `database/prisma/schema.prisma`, new migration
- **Dependencies:** P0-2
- **Acceptance criteria:** The database rejects a cross-company reference even if application code misses it
- **Estimate:** 8–14 hours
- **Complexity:** Medium
- **Risks:** Migration on populated tables

### P1-4 Connect machines, equipment and QR to the API

Add equipment to the schema, expose CRUD and QR endpoints to the UI, use URL-based QR payloads with server-issued tokens.

- **Affected files:** `src/hooks/useMachines.ts`, `src/pages/MachineDetail.tsx`, `backend/src/routes/v1/machines.routes.js`, `qrCodes.routes.js`, `src/components/machine/MachineQRSection.tsx`
- **Dependencies:** P1-2
- **Acceptance criteria:** A machine created on one device appears on another; scanning with a phone opens it
- **Estimate:** 24–40 hours
- **Complexity:** High
- **Risks:** Large impedance mismatch between nested frontend data and relational tables

### P1-5 Customers and work orders

Customer CRUD; Project/WorkOrder model with numbers, customer, responsible manager and billing mode; task CRUD API; connect the UI.

- **Affected files:** `database/prisma/schema.prisma`, `backend/src/routes/v1/tasks.routes.js`, `src/components/dashboard/*`
- **Dependencies:** P1-4
- **Acceptance criteria:** Every billable work order has a customer, a unique number and a completion timestamp
- **Estimate:** 24–40 hours
- **Complexity:** High
- **Risks:** Scope creep in project features

### P1-6 Independent time-entry statuses and locking

Split approval, payroll, invoicing and archive status; partial unique index for one running timer; transactional conditional updates; lock submitted and approved entries.

- **Affected files:** `database/prisma/schema.prisma`, `backend/src/services/timeEntryService.js`, `backend/src/utils/timeEntryRoles.js`
- **Dependencies:** P0-2
- **Acceptance criteria:** Concurrent starts create one timer; invoiced entries remain payable; technicians get 409 on submitted or approved entries
- **Estimate:** 16–28 hours
- **Complexity:** High
- **Risks:** Existing API consumers and tests assume the single status

### P1-7 Complete time registration API and UI

Manual entries, listing with filters, overtime/travel/internal categories, parts, archive, batch approval; move the UI to the API.

- **Affected files:** `backend/src/services/timeEntryService.js`, `src/components/dashboard/TaskWorkflow.tsx`, `src/components/machine/TimeTracking.tsx`, `src/components/timetracking/*`, `src/utils/timeEntryUtils.ts`
- **Dependencies:** P1-5, P1-6
- **Acceptance criteria:** The full technician-to-leader flow works across two devices with no localStorage writes
- **Estimate:** 30–50 hours
- **Complexity:** High
- **Risks:** Three separate frontend writers of time entries

### P1-8 Rates

Effective-dated employee cost rates and customer/work-order sales rates, snapshotted at approval.

- **Affected files:** `database/prisma/schema.prisma`, `backend/src/services/timeEntryService.js`
- **Dependencies:** P1-5
- **Acceptance criteria:** Approval fails clearly when a required rate is missing; later rate changes do not alter approved entries
- **Estimate:** 8–14 hours
- **Complexity:** Medium
- **Risks:** Cost rates are sensitive personal data

### P1-9 Payroll periods and export

Payroll periods, draft/finalize, global duplicate prevention, CSV export in finance's format.

- **Affected files:** New `payroll` service and routes, `src/components/payroll/PayrollManager.tsx`
- **Dependencies:** P1-6, P1-8; export format from finance
- **Acceptance criteria:** The same entry cannot be exported twice; totals match approved minutes
- **Estimate:** 16–26 hours
- **Complexity:** Medium
- **Risks:** Wrong pay if rules are ambiguous

### P1-10 Inventory on the server

Prices, stock movement ledger, transactional consumption, reservations, import with Danish number formats.

- **Affected files:** New inventory service, `src/hooks/useInventory.ts`, `src/components/inventory/*`
- **Dependencies:** P1-2
- **Acceptance criteria:** Concurrent consumption cannot oversell; every quantity change has a movement
- **Estimate:** 24–40 hours
- **Complexity:** High
- **Risks:** Migrating existing stock counts

### P1-11 Traceable invoicing core

Generic invoice lines, source allocations, numbering, draft review, finalization, credit notes and bidirectional views. See INVOICE_TRACEABILITY_REVIEW.md.

- **Affected files:** `database/prisma/schema.prisma`, new invoice service, `src/hooks/useInvoices.ts`, `src/components/invoice/*`, `src/pages/Invoices.tsx`, `src/utils/invoicePdf.ts`
- **Dependencies:** P1-5, P1-6, P1-8, P1-10
- **Acceptance criteria:** No source can be billed twice; each line links to its source; finalized invoices are immutable
- **Estimate:** 40–64 hours
- **Complexity:** High
- **Risks:** Bookkeeping compliance; keep the external accounting system authoritative

### P1-12 Adjustments and reversals

Controlled corrections after payroll export or invoicing.

- **Affected files:** `backend/src/services/timeEntryService.js`, payroll and invoice services
- **Dependencies:** P1-9, P1-11
- **Acceptance criteria:** Originals stay unchanged; adjustments carry reason, actor and link
- **Estimate:** 12–20 hours
- **Complexity:** High
- **Risks:** Double counting

### P1-13 Audit coverage and viewer

Audit logins and all administrative writes; read-only audit API.

- **Affected files:** `backend/src/services/auditLogService.js`, all v1 routes
- **Dependencies:** P1-2
- **Acceptance criteria:** Every write route produces an audit row in the same transaction
- **Estimate:** 8–12 hours
- **Complexity:** Low
- **Risks:** Log volume

### P1-14 Reliable email outbox and scheduler

Fix starvation and stuck rows, enqueue in the transaction, run a scheduler.

- **Affected files:** `backend/src/services/emailOutboxService.js`, `emailDispatcher.js`, `backend/src/jobs/*`
- **Dependencies:** P0-5
- **Acceptance criteria:** Exhausted failures do not block new mail; retries run unattended
- **Estimate:** 8–14 hours
- **Complexity:** Medium
- **Risks:** Duplicate emails

### P1-15 Uninvoiced work overview and reminders

Server-side query, dashboard widget, delay reasons and 3/7/14-day reminders.

- **Affected files:** New billing service, `src/pages/Dashboard.tsx`, `docs/REMINDERS_DESIGN.md`
- **Dependencies:** P1-11, P1-14
- **Acceptance criteria:** Totals reconcile with open billable sources; each reminder is sent once
- **Estimate:** 12–20 hours
- **Complexity:** Medium
- **Risks:** Noise if non-billable work is misclassified

### P1-16 Frontend quality for the pilot

Fix type errors, add end-to-end tests for the pilot flow, polish mobile layouts.

- **Affected files:** `src/`, new e2e suite
- **Dependencies:** P0-6
- **Acceptance criteria:** Zero type errors in pilot modules; e2e flow green in CI
- **Estimate:** 20–36 hours
- **Complexity:** Medium
- **Risks:** Hidden regressions

### P1-17 Pilot data onboarding and training

Import machines, users, customers and stock; write short user instructions.

- **Affected files:** Import scripts (new)
- **Dependencies:** P1-4, P1-10
- **Acceptance criteria:** Owner signs off imported counts
- **Estimate:** 8–16 hours
- **Complexity:** Low
- **Risks:** Poor source data

## P2: Required for commercial launch

### P2-1 Offers on the server

Offer API with customer link, revisions, acceptance and conversion to work orders.

- **Affected files:** `src/components/dashboard/OfferPanel.tsx`, new offer service
- **Dependencies:** P1-11
- **Acceptance criteria:** Accepted offers are immutable and convert once
- **Estimate:** 16–26 hours
- **Complexity:** Medium
- **Risks:** Fixed-price versus time-and-material rules

### P2-2 Maintenance and lubrication scheduling

Maintenance plans, due calculation, automatic work orders and reminders.

- **Affected files:** `src/components/ServiceHistory.tsx`, `MachineOverview.tsx`, `LubricationForm.tsx`, new service
- **Dependencies:** P1-5, P1-14
- **Acceptance criteria:** Due plans create exactly one work order per occurrence
- **Estimate:** 24–40 hours
- **Complexity:** High
- **Risks:** Recurrence edge cases

### P2-3 Document and file storage

Server-side storage with tenant-scoped authorization, size/type limits and scanning.

- **Affected files:** `src/components/MachineDocuments.tsx`, `DocumentUploadForm.tsx`, new storage service
- **Dependencies:** P1-4
- **Acceptance criteria:** Files persist and cannot be fetched across companies
- **Estimate:** 20–32 hours
- **Complexity:** Medium
- **Risks:** Malicious uploads

### P2-4 Multi-company onboarding

Platform admin role, tenant provisioning, tenant-aware login, per-company settings and numbering, suspension.

- **Affected files:** `backend/src/routes/v1/companies.routes.js`, `auth.routes.js`, `src/pages/Settings.tsx`
- **Dependencies:** P1-3
- **Acceptance criteria:** Two companies with the same user email operate independently
- **Estimate:** 24–40 hours
- **Complexity:** High
- **Risks:** Cross-tenant leakage

### P2-5 Accounting integration

Export adapter with idempotency keys and status sync.

- **Affected files:** New integration service
- **Dependencies:** P1-11; choice of system
- **Acceptance criteria:** Retries never create duplicate external invoices
- **Estimate:** 20–40 hours
- **Complexity:** High
- **Risks:** Vendor API limits

### P2-6 KPI foundation and first reports

Downtime and capacity data, reporting endpoints and data-completeness indicators.

- **Affected files:** New reporting service, `docs/KPI_ROADMAP.md`
- **Dependencies:** P1-11, P2-2
- **Acceptance criteria:** Each KPI has fixture tests and hides itself when data is incomplete
- **Estimate:** 24–40 hours
- **Complexity:** Medium
- **Risks:** Misleading figures

### P2-7 Company export and offboarding

Full per-company export and controlled deletion.

- **Affected files:** New export service
- **Dependencies:** P2-4
- **Acceptance criteria:** Export contains all and only that company's data
- **Estimate:** 10–16 hours
- **Complexity:** Medium
- **Risks:** Leaking another tenant

### P2-8 Security review and operations

External penetration test, monitoring, alerting, pagination, dependency updates, GDPR handling.

- **Affected files:** Whole repository
- **Dependencies:** P2-4
- **Acceptance criteria:** No open critical or high findings
- **Estimate:** 20–36 hours
- **Complexity:** Medium
- **Risks:** Findings may require rework

### P2-9 Legacy removal

Execute LEGACY_CLEANUP_PLAN.md.

- **Affected files:** `backend/server.js`, `src/lib/supabase.ts`, `supabase/`
- **Dependencies:** Replacement modules verified
- **Acceptance criteria:** No references remain and CI is green
- **Estimate:** 8–14 hours
- **Complexity:** Low
- **Risks:** Removing something still used

## P3: Future functionality

### P3-1 Equipment rental

Agreements, rates, off-hire, extensions and draft generation.

- **Affected files:** New rental module
- **Dependencies:** P1-11
- **Acceptance criteria:** Overlapping billing for the same equipment is rejected by the database
- **Estimate:** 60–100 hours
- **Complexity:** High
- **Risks:** Complex pricing rules

### P3-2 Purchasing

Suppliers, purchase orders, receiving, reorder suggestions.

- **Affected files:** New purchasing module
- **Dependencies:** P1-10
- **Acceptance criteria:** Receiving creates stock movements and updates cost
- **Estimate:** 40–64 hours
- **Complexity:** High
- **Risks:** Scope

### P3-3 Compliance

Certificates, inspections, expiry tracking.

- **Affected files:** New compliance module
- **Dependencies:** P2-3
- **Acceptance criteria:** Expiring items trigger reminders
- **Estimate:** 30–50 hours
- **Complexity:** Medium
- **Risks:** Regulatory expectations

### P3-4 E-learning rebuild

Server-side content, video storage, progress and approvals.

- **Affected files:** `src/pages/Elearning.tsx`, `src/components/elearning/*`
- **Dependencies:** P2-3
- **Acceptance criteria:** Progress and approvals persist across devices
- **Estimate:** 40–70 hours
- **Complexity:** High
- **Risks:** Video storage cost

### P3-5 AI assistant platform

Tool gateway, permission checks, citations, approval queue, evaluation set.

- **Affected files:** New assistant service
- **Dependencies:** P2-6, P2-8
- **Acceptance criteria:** Red-team tests show no cross-tenant or unauthorized access
- **Estimate:** 30–50 hours
- **Complexity:** High
- **Risks:** Data protection; model cost

### P3-6 Three role assistants

Workshop, warehouse and technical manager assistants.

- **Affected files:** New assistant tools
- **Dependencies:** P3-5
- **Acceptance criteria:** Each recommendation cites sources; no write without approval
- **Estimate:** 45–80 hours
- **Complexity:** High
- **Risks:** Low-quality recommendations

### P3-7 Advanced analytics

Profitability, turnover and trend reports.

- **Affected files:** Reporting service
- **Dependencies:** P2-6, P3-2
- **Acceptance criteria:** Figures reconcile with finance
- **Estimate:** 20–40 hours
- **Complexity:** Medium
- **Risks:** Incomplete cost data
