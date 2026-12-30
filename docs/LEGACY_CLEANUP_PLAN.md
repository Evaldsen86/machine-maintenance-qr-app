# Legacy Cleanup Plan

Nothing was removed during this preparation. Usage was determined by static import analysis; confirm with a search and a build before deleting.

## 1. Safe to remove now

These have no active importers. Remove in one small PR and require a passing build plus a smoke test of all routes.

| Item | Note |
|---|---|
| `src/db.ts`, `src/lib/api.ts` | Unused IndexedDB and API wrappers |
| `src/components/machine/MachineDataProvider.tsx`, `src/components/QRCodeManager.tsx`, `src/types/qr-scanner.d.ts` | Dead data/QR implementations |
| `src/components/service/TasksList.tsx`, `src/App.css` | Unused |
| `src/components/elearning/CourseForm.tsx`, `CourseList.tsx` | Unused; keep only if courses are planned soon |
| `public/index.html` | Corrupted duplicate; Vite uses the root file |
| `backend/constants/index.js` | Shadowed by `backend/constants.js` |
| Unused exports in `dateUtils.ts`, `currencyUtils.ts`, `model3DUtils.ts`, `mockData.ts` | Includes the five mock lookup helpers replaced in `MachineDetail.tsx` |
| Frontend deps `axios`, `html5-qrcode`, `qrcode.react`, `zustand`, `@types/jszip` | Also drop `zustand` from `manualChunks` |
| Backend deps `@supabase/supabase-js`, `@yudiel/react-qr-scanner`, `html5-qrcode`, `react-hot-toast`, `@types/qrcode` | Unused |
| `bun.lockb` or `package-lock.json` | Keep one |

## 2. Must remain temporarily

| Item | Why |
|---|---|
| Mock users and passwordless mock login in `src/hooks/useAuth.tsx`, `src/data/mockData.ts` | The only working demo login |
| All localStorage business stores (below) | The only storage the UI uses |
| `src/lib/inventoryDb.ts` | Live after CSV import |
| `src/lib/supabase.ts` | Imported by `AddMachine.tsx` and `MachineQRSection.tsx` |
| `public/sw.js`, `modelStorage` | Registered at startup; used by the 3D viewer |
| `excel-solution/` | Unreferenced; ask the owner |

The hardcoded admin credential in `useAuth.tsx`, `TEST_CREDENTIALS.md` and `PREVIEW_WITHOUT_ADMIN.md` is an exception: remove it first (P0-1). Mock users keep the demo usable.

## 3. Already replaced

| Legacy | Replacement | Verified? |
|---|---|---|
| Mongo auth, machines, QR | `/api/v1` auth, machines, qr-codes | API tests pass; UI not migrated |
| Supabase machine storage | Prisma `Machine` | API only |
| Client time approval | `timeEntryService.js` | API only; UI features such as manual listing, parts and archive are missing |
| Mock lookup helpers in `MachineDetail.tsx` | Stored machine data | Manually verified |

## 4. Migrate before removal

| Legacy | Replacement needed | Gate |
|---|---|---|
| Mongo backend: `backend/server.js`, `app.js`, `routes/`, `controllers/`, `models/`, `config/`, `middleware/`, `utils/`, `constants.js`, 9 test suites, `mongoose`, `mongodb-memory-server` | Switch `npm start`, `npm run dev` and `backend/Dockerfile` to `src/server.js` | `npm run test:db`, container starts. Removes the duplicate `/validate-qr` route |
| Supabase: `src/lib/supabase.ts`, `supabase/schema.sql`, `.github/workflows/deploy.yml` Supabase job | API-backed machine creation; export any hosted data | Machine and QR e2e tests |
| `dashboard_machines` | Machines, tasks, service, documents APIs | e2e per module |
| `time_entries_*` | Time API | Time flow e2e |
| `offers`, `invoices`, `payroll_entries_*` | Offer, invoice, payroll APIs | Billing e2e |
| `inventory_*`, IndexedDB `machine-qr-inventory` | Inventory API | Stock e2e |
| `elearning_*`, `checklist_*` | E-learning rebuild or retirement | Owner decision |
| `user` in localStorage | `/auth/me` | Auth e2e |
| Mock data | Demo seed behind a flag | Production bundle check |
| Root `prisma`, `@prisma/client` | Fix `prisma:generate` | Clean backend install |
| Outdated root `*.md` docs | This handover set | Owner review |

Decide per dataset whether browser data should be imported. The earlier architecture decision was not to auto-import.

## 5. Order

1. Credentials. 2. Dead code. 3. Switch backend entrypoint, then remove Mongo. 4. Remove Supabase. 5. Remove each local store after its replacement has run through the pilot.
