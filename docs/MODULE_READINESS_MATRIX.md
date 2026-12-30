# Module Readiness Matrix

Reviewed 29 December 2026 against commit `1b8a909` plus the fixes on this branch.

**How to read this.** "Backend" means working `/api/v1` endpoints. "Tables only" means Prisma models exist with no API. The only screens that call the PostgreSQL API are login and the time-entry notification settings, and only when `VITE_API_URL` is set. **No business screen reads or writes PostgreSQL**, so no module works across users and devices through the UI today. MongoDB is not used by any screen.

Legend: **Yes** = usable; **Partial** = usable with known gaps; **No** = missing or unusable. "Demo" assumes one browser and demo data. "Pilot" means real internal use at Saffiorfik.

| Module | Frontend | Backend API | PostgreSQL | UI data source | Multi-device (UI) | Backend permissions | Demo | Pilot | Production |
|---|---|---|---|---|---|---|---|---|---|
| Dashboard | Yes | No | No | localStorage + mock | No | No | Yes | No | No |
| Machines & equipment | Yes | Yes (machines) | Yes (no equipment) | localStorage + mock; legacy Supabase on `/add-machine` | No | Admin writes | Yes | No | No |
| QR codes & scanning | Yes | Yes | Yes | localStorage; optional legacy Supabase | No | Admin writes | Partial | No | No |
| Service & maintenance | Partial | No | Tables only | localStorage + mock | No | No | Partial | No | No |
| Lubrication intervals | Partial | No | Partial tables | localStorage + mock | No | No | Partial | No | No |
| Work orders & projects | No (single task) | No | No | localStorage | No | No | Partial | No | No |
| Tasks & planning | Yes | History only | Tables only | localStorage + mock | No | No | Yes | No | No |
| Time registration | Yes | Partial | Yes | localStorage | No | Yes (API only) | Yes | No | No |
| Leader approval | Yes | Yes | Yes | localStorage | No | Yes (API only) | Yes | No | No |
| Payroll | Prototype | No | Tables only | localStorage | No | No | No | No | No |
| Customers | No | No | Tables only | Free text | No | No | No | No | No |
| Inventory & spare parts | Yes | No | Tables only | localStorage / IndexedDB | No | No | Yes | No | No |
| Purchasing | No | No | No | – | No | No | No | No | No |
| Offers & quotations | Yes | No | Tables only | localStorage | No | No | Yes | No | No |
| Invoicing | Partial | No | Tables only (time lines) | localStorage | No | No | Partial | No | No |
| Equipment rental | No | No | No | – | No | No | No | No | No |
| Documents | Partial | No | Tables only | localStorage metadata, temporary blob URLs | No | No | No | No | No |
| Archives | Partial | Read filter only | No archive model | localStorage | No | Partial (API) | Partial | No | No |
| Compliance | No | No | No | – | No | No | No | No | No |
| E-learning | Partial | No | No | localStorage, temporary blob URLs | No | No | No | No | No |
| Notifications & reminders | Partial | Yes (one event) | Yes | API for one setting; rest in memory | Settings only | Admin only | Partial | No | No |
| User management | Prototype | Partial | Yes | In-memory mock | No | Admin writes | No | No | No |
| Company management | No | Partial | Yes | Static text | No | Admin (too broad) | No | No | No |
| KPI & reporting | No | No | No | localStorage figures | No | No | No | No | No |

## Testing coverage

- **Automated:** backend auth, machines, QR, time entries, email notifications and tenant isolation (`backend/tests/*_api.test.js`).
- **Manual browser check in this review:** login, dashboard, machine creation and details, QR generation/download/manual lookup, service record, task creation, timer, approval, inventory, offers, invoicing, archive, and page loads for the rest.
- **No automated frontend tests exist.** Camera scanning was not tested with a real camera.

## Notes per module

| Module | Current limitations | Remaining before production |
|---|---|---|
| Dashboard (`src/pages/Dashboard.tsx`) | Counts are local; map opens over Greenland while demo machines are in Denmark | Server aggregates, uninvoiced-work widget |
| Machines (`src/hooks/useMachines.ts`, `src/pages/MachineDetail.tsx`) | Uploaded images vanish on reload; no year/brand input; `/add-machine` needs Supabase | API wiring, equipment model, file storage |
| QR (`src/components/qr-scanner/*`, `MachineQRSection.tsx`) | JSON payload unreadable by a phone camera app; anonymous access shows rates | URL payloads, server tokens, revocation, public view |
| Service (`src/components/ServiceHistory.tsx`, `MachineOverview.tsx`) | Only the first equipment type's history is listed; default schedules are invented | Maintenance plans and API |
| Lubrication (`src/components/LubricationForm.tsx`) | Fixed intervals; duplicate follow-up tasks; history hidden for non-first equipment | Per-machine intervals, reminders |
| Work orders (`createProjectFromOffer` in `OfferPanel.tsx`) | A "project" is one task without a number | Project/work order model |
| Tasks (`src/components/dashboard/*`) | Stopping the timer returns the task to "pending"; entries matched by title; title/deadline not editable | Task API, explicit completion |
| Time (`src/components/timetracking/*`, `TimeTracking.tsx`) | No one-timer rule across machines; approved entries editable; stale overwrites | See DEVELOPER_HANDOVER.md §6 |
| Approval (`TimeEntryManager.tsx`, `TaskWorkflow.tsx`) | Task approval is admin-only and separate from time approval; warehouse role can approve time | One server-enforced approval flow |
| Payroll (`src/components/payroll/PayrollManager.tsx`) | Own hours only; remainder minutes counted as overtime; export and send are fake | Full payroll export |
| Customers | No register | Customer CRUD |
| Inventory (`src/hooks/useInventory.ts`, `src/pages/Inventory.tsx`) | No movement ledger; CSV import mishandles Danish formats; search skews totals in IndexedDB mode | Server ledger, prices in schema |
| Purchasing | Only a cost field and an "awaiting parts" status | Suppliers, orders, receiving |
| Offers (`OfferPanel.tsx`) | Stock deducted on acceptance; double invoicing possible; invoiced offers deletable | Offer API and locking |
| Invoicing (`src/hooks/useInvoices.ts`) | Drafts only, no number, hardcoded PDF details | See INVOICE_TRACEABILITY_REVIEW.md |
| Rental | Absent | New module |
| Documents (`src/components/MachineDocuments.tsx`) | Content lost on reload; client-side permissions | Server storage |
| Archives (`src/pages/Archive.tsx`) | A searchable list with no archive state; route open to all roles | Archive state, retention, authorization |
| Compliance | Absent | New module |
| E-learning (`src/pages/Elearning.tsx`) | Checklists cannot be opened; approvals blocked | Rebuild on server |
| Notifications (`TimeEntryNotificationSettings.tsx`) | Other settings only show a toast; UI time entries trigger nothing | Scheduler, outbox fixes |
| Users (`src/pages/UserManagement.tsx`) | Changes lost on navigation | Role assignment API and wiring |
| Companies | Any company admin can create companies | Platform administration |
| KPI | Absent | See KPI_ROADMAP.md |
