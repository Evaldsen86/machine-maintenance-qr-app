# Maskiina.gl – Developer Handover

Prepared 29 December 2026 from `main` at `1b8a909` (6 August 2026). Where older documents disagree with this one, this one reflects the current code.

Related: [Module matrix](MODULE_READINESS_MATRIX.md) · [Invoicing](INVOICE_TRACEABILITY_REVIEW.md) · [Tasks](DEVELOPER_TASK_LIST.md) · [Pilot](INTERNAL_PILOT_PLAN.md) · [Cleanup](LEGACY_CLEANUP_PLAN.md) · [KPI](KPI_ROADMAP.md) · [AI](AI_ASSISTANTS_ROADMAP.md) · [Demo guide (Danish)](DEMO_GUIDE.md)

> **Update, 30 December 2026.** Public QR access, removal of the hardcoded credential and auth fallbacks, and the switch of `npm start` to the PostgreSQL backend are implemented. See [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md) and [ROADMAP.md](ROADMAP.md). Sections 4–9 below describe the state before that update.

> **Update: automation.** A PostgreSQL job worker (`npm run worker` in `backend/`) now delivers the email outbox and runs two opt-in reminders for forgotten timers and pending approvals. Admins configure them at `/automation`. See the top of [AUTOMATION_ENGINE_DESIGN.md](AUTOMATION_ENGINE_DESIGN.md).

> **Update: sessions and roles.** Login is company-aware. Access tokens stay short-lived; a rotating refresh token in an HttpOnly cookie keeps the session alive. Logout, disable, password change and role change revoke the session on the server. Admins manage users at `/user-management` in API mode. See [DEMO_GUIDE.md](DEMO_GUIDE.md).

> **Update: self-hosted foundation.** Docker Compose now starts PostgreSQL, migrations, the v1 API, the worker and Nginx. CI runs install, build and PostgreSQL tests. Local backup and restore scripts are in `scripts/`. See [README_SELF_HOSTING.md](README_SELF_HOSTING.md) and [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

## 1. Summary

Maskiina.gl is a CMMS and operations platform for workshops and service companies, first for internal use at Saffiorfik and later for other companies. It should be self-hosted.

The repository holds two largely separate things:

1. A broad **clickable prototype** (React) that stores data in the browser.
2. A narrow **PostgreSQL backend** (Phase 6A plus a time-registration pilot) covering auth, users, machines, QR codes, time entries and one email notification.

They meet only at login and one settings panel. The prototype is suitable for a demo. The system is not ready for an internal pilot or production.

## 2. Architecture

| Layer | Location | State |
|---|---|---|
| Frontend: React 18, TypeScript, Vite, react-router, shadcn | `src/` | Active |
| Browser storage hooks | `src/hooks/useMachines.ts`, `useInventory.ts`, `useInvoices.ts`, `src/utils/timeEntryUtils.ts` | Active |
| API client | `src/lib/apiClient.ts` | Login, machines, QR and settings |
| Target backend: Express, Prisma, Zod, JWT | `backend/src/` (`/api/v1`) | Runs after the fixes here |
| Schema and migrations | `database/prisma/` | 29 models, 3 migrations |
| Legacy Express + MongoDB | `backend/server.js` and siblings | Only under `start:legacy`; unused by UI |
| Legacy Supabase | `src/lib/supabase.ts`, `supabase/` | One live call site |
| Docker / nginx | `docker-compose.yml`, `Dockerfile`, `backend/Dockerfile`, `docker/nginx.conf` | Self-hosted stack: migrations, API, worker, SPA, health checks |
| CI | `.github/workflows/ci.yml` | Install, build, unit tests and PostgreSQL tests. Skipped DB tests fail CI |

History: prototype 2025–2026; audit and architecture decision June 2026; Phase 6A and time pilot July 2026; email outbox August 2026. Phase numbering differs between `ROADMAP.md`, `ARCHITECTURE_DECISION.md` and `AUDIT_REPORT.md`.

## 3. Getting started

### Frontend demo

```bash
npm install
npm run demo       # http://localhost:8081
```

Leave `VITE_API_URL` unset for the demo. Demo mode exists only on the dev server when `VITE_DEMO_MODE=true` (`npm run demo`). A failed API login never opens a local session. Supabase variables are no longer required.

### Backend on an isolated database

Until P0-2 is approved, `npm run prisma:migrate:local` applies migrations from a temporary copy without the byte-order mark (local databases only):

```bash
createdb maskiina_dev
cd backend && npm install
export DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/maskiina_dev"
export JWT_SECRET="$(openssl rand -hex 32)"
export CORS_ORIGIN="http://localhost:8081"
npm run prisma:generate

npm run prisma:migrate:local
export SEED_PASSWORD="<choose at least 12 characters>"
npm run seed:v1    # keeps existing passwords on rerun
npm start          # http://localhost:3000/api/v1/health
```

In a second shell with the same variables, run `npm run worker` for background jobs. `npm run demo:reminders` adds local sample data; `npm run test:e2e:automation` from the root checks the UI.

To connect the UI, set `VITE_API_URL=http://localhost:3000/api/v1` and run `npm run dev`. Only API-backed screens are shown in that mode. Login needs the company slug (`default-company` unless you changed `SEED_COMPANY_SLUG`). Refresh uses an HttpOnly cookie on `/api/v1/auth`, which is the safe choice for a same-origin self-hosted install: JavaScript cannot read it, and `SameSite=Lax` blocks cross-site posts. Integration tests: `RUN_PHASE6A_DB_TESTS=true npm run test:db`. The variables must be exported in the shell; `backend/.env` alone leaves the tests skipped. Never point tests at a real database.

### Docker

Copy `.env.example` to `.env`, replace the placeholder secrets, then run `docker compose up --build`. Nginx serves the SPA over HTTPS and proxies `/api/v1` to the backend. The database port is not published. Until P0-2 is approved, Compose applies migrations through `prisma:migrate:compose`, which uses a temporary BOM-stripped copy and does not rewrite the committed migration. Details: [README_SELF_HOSTING.md](README_SELF_HOSTING.md).

## 4. Verification results

| Check | Command | Result | Detail |
|---|---|---|---|
| TypeScript | `npx tsc -p tsconfig.app.json --noEmit` | FAILED | 202 errors (206 before). The `tsc` inside `build` checks no files |
| Production build | `npm run build` | PASSED | |
| Lint | `npm run lint` | FAILED | Invalid `--ext` flag; `npx eslint src` fails on missing `typescript-eslint` |
| Frontend unit tests | – | NOT AVAILABLE | None exist |
| Backend syntax | `node --check` on each `.js` in `backend/src`, `backend/tests` | PASSED | 64 files |
| Backend tests without DB | `cd backend && npm test` | FAILED | 43 passed, 39 failed, 23 skipped. All failures: the legacy Mongo test server cannot start (`libcrypto.so.1.1` missing) |
| v1 unit tests | `npx jest tests/email_unit.test.js` | PASSED | 4 passed |
| Prisma validate | `npx prisma validate --schema ../database/prisma/schema.prisma` | PASSED | |
| Prisma generate | `npm run prisma:generate` | PASSED | |
| Migrations as committed | `npm run prisma:migrate:deploy` | FAILED | UTF-8 BOM, PostgreSQL error 42601 |
| Migrations, BOM-stripped copy | see §3 | PASSED | `prisma migrate diff` found no drift |
| Integration tests | `npm run test:db` | PASSED | 38 passed on isolated PostgreSQL 16, including 20 new isolation tests |
| Docker | `docker compose up` | NOT AVAILABLE | Docker not installed |
| Browser walkthrough | Headless Chrome, 1366×900 and 390×844 | PASSED | Manual script; camera scanning not tested |

## 5. Backend review

| Area | Assessment |
|---|---|
| Schema | `companyId` everywhere; decimals for money. Many models have no API. Missing: equipment, projects, prices on parts, maintenance plans, generic invoice lines |
| Migrations | Blocked by the BOM. Time tables were folded into the initial migration |
| Authentication | Company slug + email + password. Refresh with rotation and reuse detection. Server-side logout. See the update at the top |
| Password hashing | bcrypt cost 12, adequate |
| JWT | 15 min access token in memory. Refresh token in an HttpOnly cookie. Sessions are revoked on logout, disable, password change and role change |
| Permissions | Role checks remain; admins assign and revoke roles. Finance can read machines and all time entries |
| Endpoints | `/auth/login`, `/companies`, `/users`, `/roles`, `/machines`, `/qr-codes`, `/time-entries`, `/tasks/:id/time-entries`, `/notification-settings`, `/email-outbox`, `/internal/jobs` |
| Validation | Zod on inputs; some unbounded fields |
| Errors | Prisma conflicts and CORS rejections become 500; 5xx not logged in production |
| Transactions | Used for time writes with audit, but state is checked before the transaction |
| Audit | Time entries and notifications only; no read API |
| Documents | No server storage |
| Backup | Documentation only |
| Email outbox | Can stall after repeated failures; no scheduler for retries |

## 6. Time registration and payroll

| Requirement | Prototype UI | Backend |
|---|---|---|
| Start/stop | Yes | Yes |
| Manual entry | Edit only | Column only |
| Several technicians per job | Yes | Yes |
| One active timer | Per machine only | Checked in code, race possible |
| Breaks | No | Yes |
| Overtime / travel / internal | No (payroll "overtime" is leftover minutes) | No |
| Billable split | No | Yes, defaults to all billable |
| Employee / customer rates | Per task | Snapshot columns, no rate tables |
| Approval | Yes | Yes; admins may self-approve |
| Correction request | Reject only | Yes |
| Payroll periods | Month picker | `PayrollExport` table only |
| CSV/Excel export | Fake | No |
| Task / machine history | Machine yes; task by title | Yes |
| Audit | No | Yes |

**Gaps against the required design**

- One `TimeEntryStatus` enum mixes approval, payroll, invoicing and archiving, so an entry cannot be both invoiced and payable.
- Technicians can edit `submitted` entries (`TECHNICIAN_EDITABLE_STATUSES` in `backend/src/utils/timeEntryRoles.js`). In the UI they can edit approved ones too.
- A stopped timer keeps status `active`, which blocks the next timer until it is submitted.
- `adminOverride` can set any status; there is no adjustment or reversal flow.
- `PayrollExportLine` and `InvoiceTimeLine` uniqueness is per parent only.
- Leaders cannot register time. No list, manual, parts, archive, payroll or invoice endpoints.

**Target:** `approvalStatus` (draft, running, submitted, correction_requested, approved, rejected), `payrollStatus` (not_eligible, eligible, exported, adjusted), `billingStatus` (not_billable, unbilled, partially_billed, billed), and `archivedAt`. Derive the two financial statuses from allocation rows.

**Sequence:** (1) split statuses and add a partial unique index for running timers; (2) conditional updates and edit locks; (3) manual entry, listing, categories; (4) rates; (5) UI migration; (6) payroll export with a global uniqueness rule; (7) billing allocations; (8) adjustments and reversals.

## 7. Multi-company readiness

The foundation is sound: every table has `companyId`, and the token's company scopes queries. `backend/tests/tenant_isolation_api.test.js` covers cross-company reads, writes, references and forged tokens.

| Area | State |
|---|---|
| Users, machines, notifications | Scoped in API |
| Customers, tasks, inventory, documents | Scoped columns, no API |
| Work orders, prices, AI | Do not exist |
| Settings | Notification settings only |
| Invoice numbering | Unique per company; no generator |
| Export, per-company restore | Do not exist |

Open risks: foreign keys do not include `companyId`; any company admin can call `POST /companies`; suspended companies are not blocked. Login now requires the company slug. The prototype UI has no tenancy at all.

## 8. Security concerns

1. A hardcoded admin credential with a real-looking address is in `src/hooks/useAuth.tsx` and two root docs. The repository is public. Rotate it.
2. Failed API logins fall back to mock login, where any password works.
3. UI roles come from editable localStorage; `/invoices` and `/arkiv` lack role guards.
4. Default seed passwords and placeholder secrets are accepted.
5. Login rate limiting, session revocation and API security headers are in place. A reverse proxy should still add the same headers for the SPA.
6. Any user can list colleagues' contact details and all QR tokens.
7. Anonymous QR view in the prototype exposes task rates.
8. A third-party script is loaded in `index.html`; print views do not escape HTML.
9. The invoice PDF contains hardcoded bank and company details.

## 9. Changes made in this preparation

**Backend:** fixed the import that stopped startup and the failing seed; tenant checks on `customerId`, `machineId`, `taskId`; 401 for bad tokens; disabled users rejected; skipped tests reported as skipped; `test:db` script; isolation tests.

**Frontend:** starts without Supabase; reload keeps the session; dialogs scroll; QR generation, PNG download, scan parsing and exact manual lookup; machine records persist across reload and delete works; task creation on empty machines with real assignees; task dialog stays open; invoices and offers saved immediately; correct due dates and hourly rate; offer/task links on invoices; live dashboard counts; inventory import and refresh keep existing parts; payroll period boundaries and reload; reduced mobile overflow.

Deliberately unchanged: stopping a timer returns the task to pending, approval is admin-only for tasks, and unapproved time can be invoiced. These need product decisions.

## 10. Decisions for the owner

1. Approve repairing the initial migration.
2. Make the repository private and rotate the exposed password.
3. Pilot scope: time and payroll first, or invoicing included.
4. Which accounting and payroll systems to integrate with.
5. Who approves: may leaders approve tasks and invoice; may admins self-approve?
6. Whether stopping work completes a task.
7. Rules for overtime, breaks, rounding and rates.
8. Whether existing browser or Supabase data must be migrated.
9. Hosting location and backup retention.
