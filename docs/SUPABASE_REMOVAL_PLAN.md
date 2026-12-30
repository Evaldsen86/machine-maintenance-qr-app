# Supabase and MongoDB Removal Plan

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [Legacy cleanup plan](LEGACY_CLEANUP_PLAN.md) · [Self-hosted architecture](SELF_HOSTED_ARCHITECTURE.md) · [Public QR access](PUBLIC_QR_ACCESS_DESIGN.md) · [Legacy backend status](LEGACY_BACKEND_STATUS.md) · [Architecture decision](ARCHITECTURE_DECISION.md) · [Developer handover](DEVELOPER_HANDOVER.md)

## 1. Goal and summary

Maskiina.gl must build, start and run every feature without Supabase or MongoDB credentials, and the repository must contain no code path to either. PostgreSQL behind `/api/v1` is the replacement for both.

| Dependency | Remaining live use | Replacement |
|---|---|---|
| Supabase | One routed page, `src/pages/AddMachine.tsx`, plus a CI backup job | `POST /api/v1/machines`; self-hosted backups |
| MongoDB | Legacy server under `backend/`, unused by the UI | Existing `/api/v1` machines and QR endpoints |
| Browser storage | Most business screens | Per-module APIs (section 7) |

The audit is a static search of the working tree for `supabase`, `postgrest`, `gotrue`, `mongo` and related API calls. Hosted accounts, GitHub secrets and Vercel settings cannot be seen from the repository.

[LEGACY_CLEANUP_PLAN.md](LEGACY_CLEANUP_PLAN.md) remains the authority for general dead-code removal. This plan details the Supabase and MongoDB parts of its sections 2, 4 and 5.

## 2. Supabase inventory

### 2.1 Packages and client

| File | Dependency | Action |
|---|---|---|
| `package.json` | `@supabase/supabase-js` ^2.39.3 | Remove |
| `package-lock.json`, `bun.lockb` | Locked Supabase packages | Regenerate; keep one lockfile per [LEGACY_CLEANUP_PLAN.md](LEGACY_CLEANUP_PLAN.md) |
| `backend/package.json`, `backend/package-lock.json` | `@supabase/supabase-js` ^2.49.4, never imported | Remove |
| `src/lib/supabase.ts` | `createClient`, `isSupabaseConfigured`, `machineService`, `Machine` type with numeric `id` | Delete after its importers are gone |

### 2.2 Importers and API calls

| File | Usage | Reachable | Action |
|---|---|---|---|
| `src/components/machine/MachineQRSection.tsx` | Previously `isSupabaseConfigured`, `machineService.updateMachine` and `getMachineById` | Yes | **Removed in this change.** See [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md) |
| `src/pages/AddMachine.tsx` | `machineService.createMachine`, then writes `dashboard_machines` | Demo mode only: `/add-machine` in `src/App.tsx`, linked from `src/components/machine/MachineNotFound.tsx` | Migrate (section 4) |
| `src/components/machine/MachineDataProvider.tsx` | All `machineService` CRUD methods plus direct `machineService.supabase.from('tasks' \| 'maintenance')` updates and deletes | No | Delete |
| `src/components/QRCodeManager.tsx` | `machineService.generateQRCode`, `validateQRCode` | No | Delete |
| `src/lib/api.ts` | `getMachines` via `supabase.from('machines')` | No | Delete |
| `src/types/index.ts` | Stale comment saying IDs must be numbers for Supabase | Comment only | Correct the comment |

### 2.3 Coverage by Supabase product

| Area | Finding |
|---|---|
| Database | `machines`, `tasks`, `maintenance` through `supabase.from(...)`. No RPC calls |
| Auth | No sign-in flow. `src/lib/supabase.ts` enables `persistSession`, `autoRefreshToken` and `detectSessionInUrl` and registers a logging-only `onAuthStateChange` listener. `detectSessionInUrl` can interfere with URL fragments on the app's own routes |
| Storage | None. No `storage.from(...)` calls or buckets |
| Realtime and Edge Functions | None |
| Offline cache | `src/lib/supabase.ts` opens the IndexedDB database `machine-history-qr` at import time |

### 2.4 Schema

`supabase/schema.sql` creates `machines`, `tasks` and `maintenance`, drops them first if they exist, and grants open row-level security (`USING (true)`). It has no tenant column. The client disagrees with it: IDs are UUIDs in SQL but numbers in TypeScript, and `AddMachine.tsx` sends `status`, `equipment`, `location` and `coordinates`, which the schema lacks. The file must never be run against the self-hosted database.

### 2.5 Environment variables, deployment and CI

| Item | Location | Action |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Read in `src/lib/supabase.ts`; absent from `.env.example` | Remove with the client and from any hosting settings |
| `SUPABASE_PROJECT_ID`, `SUPABASE_SERVICE_KEY` | GitHub secrets referenced by `.github/workflows/deploy.yml` | Delete the secrets and revoke the key |
| `backup` job | `.github/workflows/deploy.yml`, daily `POST` to the Supabase management API | Remove; replace with self-hosted backups |
| `deploy` job and `VERCEL_*` secrets | `.github/workflows/deploy.yml`, `vercel.json`, `.vercel` in `.gitignore` | Replace with the CI and image pipeline in [SELF_HOSTED_ARCHITECTURE.md](SELF_HOSTED_ARCHITECTURE.md) |

`docker-compose.yml`, `Dockerfile`, `backend/Dockerfile`, `docker/nginx.conf`, `.env.example` and `backend/.env.example` contain no Supabase references. No tests reference Supabase, and the only frontend test is `e2e/public-qr.e2e.mjs`.

**Current behavior without credentials (existing):** `src/lib/supabase.ts` logs a warning and creates a client for an unroutable host, so the app starts. Saving on `/add-machine` still fails. A malformed `VITE_SUPABASE_URL` combined with a key still throws at module load.

### 2.6 Documentation

| File | Content | Action |
|---|---|---|
| `SUPABASE_SETUP.md` | Setup guide | Delete |
| `README.md` | Lists Supabase as backend and requires its variables | Rewrite setup section |
| `PROJECT_STATUS.md`, `LOCAL_SETUP_GUIDE.md`, `QUICK_START.txt`, `CHATGPT_PROMPT_DK.md` | Outdated Supabase setup and troubleshooting | Delete or archive after owner review |
| `docs/AUDIT_REPORT.md`, `docs/ARCHITECTURE_DECISION.md`, `docs/API_PHASE_6A.md`, `docs/DATABASE_SCHEMA.md` | Historical analysis | Keep; mark as historical |
| `docs/DEVELOPER_HANDOVER.md`, `docs/MODULE_READINESS_MATRIX.md`, `docs/LEGACY_CLEANUP_PLAN.md`, `docs/DEVELOPER_TASK_LIST.md` | Current status | Update when removal lands |

## 3. MongoDB inventory

### 3.1 Runtime code

| File | Dependency |
|---|---|
| `backend/package.json`, `backend/package-lock.json` | `mongoose` ^7.0.3, `mongodb-memory-server` ^8.12.0; legacy scripts `start:legacy` and `dev:legacy` introduced by the startup switch |
| `backend/server.js` | Connects to MongoDB and listens on port 5000 by default |
| `backend/app.js` | Express app with open CORS, mounting `/api/machines` without authentication |
| `backend/config/database.js` | `mongoose.connect(process.env.MONGODB_URI)`; exits the process on failure |
| `backend/models/Machine.js` | Single Mongoose model with embedded tasks, maintenance and oil data |
| `backend/routes/machines.js` | CRUD, tasks, maintenance, oil, QR and a duplicated `POST /validate-qr` |
| `backend/controllers/machineController.js` | Mongoose queries and QR generation |
| `backend/middleware/errorHandler.js`, `backend/middleware/validateMachine.js` | Mongoose error mapping and legacy validation |
| `backend/utils/helpers.js`, `backend/constants.js`, `backend/constants/index.js` | Legacy helpers and constants |

No file in `backend/src/` imports legacy code, and no frontend file calls `/api/machines`. `express`, `cors`, `morgan`, `dotenv`, `jest`, `supertest` and `nodemon` are shared with v1 and stay. `qrcode` in `backend/package.json` is used by the legacy controller and by the public QR tests to generate PNG fixtures; keep it as a dev dependency or replace the fixtures.

### 3.2 Tests

| Group | Files in `backend/tests/` |
|---|---|
| Need `mongodb-memory-server` | `Machine.test.js`, `machines.test.js`, `machineController.test.js`, `server.test.js` |
| Mocks Mongoose | `database.test.js` |
| Legacy only, no database | `constants.test.js`, `errorHandler.test.js`, `helpers.test.js`, `validateMachine.test.js` |
| v1, keep | All `*_unit.test.js` and `*_api.test.js` suites and `support/` |

`npm test` runs the legacy suites. [DEVELOPER_HANDOVER.md](DEVELOPER_HANDOVER.md) recorded 39 failures because the in-memory MongoDB binary could not start. The v1 integration suites are skipped unless enabled, so after removal `npm test` must include them or CI must run both.

### 3.3 Configuration, deployment and docs

- `MONGODB_URI` is read only by `backend/config/database.js` and `backend/tests/database.test.js`. It appears in `backend/README.md`, `PROJECT_STATUS.md` and historical docs, and in neither `.env.example`.
- No Compose service or GitHub Actions job provisions MongoDB. Existing: default startup and `backend/Dockerfile` now run the v1 server.
- Rewrite `backend/README.md` for v1. Remove MongoDB instructions from `PROJECT_STATUS.md` and `CHATGPT_PROMPT_DK.md`. Retire `docs/LEGACY_BACKEND_STATUS.md` and update the note in `docs/TIME_REGISTRATION_PILOT_VERIFICATION.md`. Other mentions are in the historical and status docs listed in section 2.6.

## 4. Replacement mapping

| Legacy call | Replacement | State |
|---|---|---|
| `getAllMachines`, `getMachineById` | `GET /api/v1/machines`, `GET /api/v1/machines/:id` | Existing |
| `createMachine`, `updateMachine`, `deleteMachine` | `POST`, `PATCH`, `DELETE /api/v1/machines` (admin only) | Existing |
| `generateQRCode`, `validateQRCode` | `/api/v1/qr-codes` and the public QR flow | See [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md) |
| Task calls | Task and work order API | P1-5 |
| Maintenance and oil calls | Maintenance API | P2-2 |
| Supabase Auth options | `/api/v1/auth` | Login existing; P1-1 |

Only `createMachine` has a live caller. The other calls disappear with the dead code, so Supabase removal does not wait for the task or maintenance APIs.

### Migrating `src/pages/AddMachine.tsx`

The dashboard's own dialog in `src/pages/Dashboard.tsx` saves through `src/hooks/useMachines.ts`. `/add-machine` should use that same path.

1. **Interim, to unblock removal:** save through `useMachines`, or redirect `/add-machine` to the dashboard and open its dialog. This is a temporary bridge and adds no new storage.
2. **Target (P1-4):** `useMachines` calls `/api/v1/machines` through `src/lib/apiClient.ts`. Map `location` to `locationName`/`locationAddress` and `coordinates` to `latitude`/`longitude`. The form's statuses (`active`, `maintenance`, `inactive`) are valid in `backend/src/validators/machineSchemas.js`. Equipment needs `MachineEquipment`.
3. Show API errors to the user. A failed API write never falls back to browser storage.

## 5. Removal sequence

Each step is a separate, revertible change.

| Step | Work | Gate |
|---|---|---|
| 1. Secure hosted data | Owner confirms whether a Supabase project or MongoDB database holds data. If so, take an export (`pg_dump` or `mongodump`) into restricted storage and restrict open access | Written owner confirmation |
| 2. Remove dead code | Delete `MachineDataProvider.tsx`, `QRCodeManager.tsx`, `src/lib/api.ts` and the unused backend package | Build passes |
| 3. Detach `/add-machine` | Apply the interim or target path from section 4 | Creating a machine from `/add-machine` works |
| 4. Remove the client | Delete `src/lib/supabase.ts`, `supabase/schema.sql`, `SUPABASE_SETUP.md` and the frontend package; fix the comment in `src/types/index.ts` | Build and smoke test with no Supabase variables |
| 5. Replace CI | Remove the Supabase job and move to the new pipeline | CI green |
| 6. Remove MongoDB | After the v1 container is verified, delete the files in section 3, the legacy scripts and both packages | `npm run test:db` passes and the container starts |
| 7. Update docs | Apply sections 2.6 and 3.3 | Setup works by following `README.md` alone |
| 8. Decommission | Revoke keys, delete GitHub and Vercel secrets, then shut down hosted projects | Owner approval; this step is irreversible |
| 9. Prevent return | CI fails on `@supabase/`, `mongoose`, `mongodb` or `VITE_SUPABASE_` in source and manifests | Check active in CI |

[LEGACY_CLEANUP_PLAN.md](LEGACY_CLEANUP_PLAN.md) orders MongoDB before Supabase. The two are independent, and Supabase can go first because its only live caller has a simple replacement.

### Optional data import

Import only if the owner asks. Use a one-off script outside the application that reads the export, targets one explicit `companyId`, supports a dry run and reports counts. Map `machines` to `Machine` by `serialNumber`, `tasks` to `Task` (`in-progress` becomes `in_progress`) and `maintenance` to `MaintenanceRecord`. MongoDB ObjectIds get new UUIDs, with the old ID kept in `metadata` for idempotent reruns. Do not import users or credentials.

## 6. Acceptance criteria

- `npm ci && npm run build` and backend startup succeed in an environment with no Supabase or MongoDB variables.
- The production bundle contains no Supabase client, and the browser makes no requests to Supabase hosts.
- A repository search finds references only in historical documentation and in this plan.
- No Supabase secrets remain in CI or hosting settings.

## 7. Remaining browser storage

These stores persist the prototype screens, which are now reachable only in local demo mode. With `VITE_API_URL` set, the app uses only `maskiina_access_token` and the stores opened at startup (`modelStorage`, `machine-history-qr`, `public/sw.js`). Each is removed only after its replacement has passed the pilot, following section 4 of [LEGACY_CLEANUP_PLAN.md](LEGACY_CLEANUP_PLAN.md).

### localStorage

| Key | Main files | Replacement |
|---|---|---|
| `user` | `src/hooks/useAuth.tsx` | Demo mode only; replaced by the existing `/auth/me` |
| `maskiina_access_token` | `src/lib/apiClient.ts` | Session design in P1-1 |
| `users` (read only) | `src/pages/Dashboard.tsx`, `src/pages/Elearning.tsx`, `src/components/dashboard/TaskCalendar.tsx`, `src/components/timetracking/EmployeeTimeDashboard.tsx` | Users API (P1-2) |
| `dashboard_machines` (machines, tasks, equipment, history) | `src/hooks/useMachines.ts`, `src/pages/AddMachine.tsx`, `src/components/Navbar.tsx`, `src/utils/timeEntryUtils.ts`, `src/pages/Elearning.tsx` | P1-4, P1-5, P2-2, P2-3 |
| `machines` (read only) | `src/pages/Elearning.tsx` | P1-4 |
| `time_entries_<machineId>` | `src/utils/timeEntryUtils.ts`, `src/components/dashboard/TaskWorkflow.tsx`, `src/components/machine/TimeTracking.tsx`, `src/pages/Profile.tsx` | P1-7 |
| `payroll_entries_<userId>` | `src/pages/Profile.tsx`, `src/components/payroll/PayrollManager.tsx` | P1-9 |
| `inventory_parts`, `inventory_sale_lines` | `src/hooks/useInventory.ts` | P1-10 |
| `invoices` | `src/hooks/useInvoices.ts` | P1-11 |
| `offers` | `src/components/dashboard/OfferPanel.tsx`, `src/components/machine/MachineOffersCard.tsx`, `src/pages/Archive.tsx` | P2-1 |
| `elearning_videos`, `elearning_checklists`, `elearning_approvals`, `elearning_progress_<userId>`, `checklist_<machineId>` | `src/pages/Elearning.tsx`, `src/pages/Profile.tsx`, `src/components/elearning/ChecklistView.tsx` | Owner decision: rebuild or retire |
| `model3d_*` | `store3DModel` in `src/utils/model3DUtils.ts` (no callers) | Delete |

### IndexedDB and Cache Storage

| Store | File | State and target |
|---|---|---|
| `machine-qr-inventory` | `src/lib/inventoryDb.ts` | Live after CSV import; P1-10 |
| `modelStorage` | `src/main.tsx`, `src/utils/model3DUtils.ts` | Used by the 3D viewer; P2-3, optionally kept as a cache |
| `modelBlobStorage`, cache `model-cache-v2` | `public/sw.js` | Registered at startup; rework or remove with P2-3 |
| `machine-history-qr` | `src/lib/supabase.ts` | Goes with the Supabase client |
| `machineHistoryDB` | `src/db.ts` | Unused; delete |

No `sessionStorage` use was found. After migration, browser storage holds only UI preferences, unsaved drafts and disposable caches. The earlier decision in [ARCHITECTURE_DECISION.md](ARCHITECTURE_DECISION.md) not to auto-import browser data still stands.

## 8. Open owner decisions

1. Does any hosted Supabase project or MongoDB database contain data worth keeping, and for how long must exports be retained?
2. Should `/add-machine` stay as a page or fold into the dashboard dialog?
3. When may the Vercel deployment be switched off?
4. Should any browser-stored data be imported?
5. Rebuild or retire e-learning?

## 9. Implementation tasks

See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).

- P0-6 CI
- P0-7 Backups
- P1-1 Auth
- P1-2 Roles
- P1-4 Machines and equipment
- P1-5 Customers and work orders
- P1-7 Time API
- P1-9 Payroll
- P1-10 Inventory
- P1-11 Invoicing core
- P1-19 Supabase removal
- P2-1 Offers
- P2-2 Maintenance
- P2-3 File storage
- P2-9 Legacy removal
