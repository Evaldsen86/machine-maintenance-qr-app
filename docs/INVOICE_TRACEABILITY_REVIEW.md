# Invoice Traceability Review

Sections 1–4 describe the code as it is. Sections 5–8 are design proposals that have **not** been implemented.

## 1. Conclusion

Invoicing is a browser-only prototype. It can turn hours and parts into a draft and print a PDF, but it cannot reliably answer "which work is on this invoice?" or "what is left to invoice on this job?". There is no invoice number, no finalization, no duplicate protection and no server enforcement. The PostgreSQL tables cover only time lines and have no API.

## 2. Current implementation

### 2.1 Creation paths

| Path | Code | Links stored | Problems |
|---|---|---|---|
| From a task | `generateInvoice` in `src/components/dashboard/TaskWorkflow.tsx` → `buildInvoiceItems` / `handleGenerateInvoice` in `src/components/invoice/InvoiceGenerator.tsx` | `taskId`, `machineId`, `offerId` (added in this review), `items[].timeEntryId`, `items[].partId`, `task.invoiceId` | Includes unapproved (`completed`) entries; matches entries by title substring; `customerId` is `'default'`; marks the whole task invoiced even if only some entries were chosen |
| From an offer | `createInvoiceFromOffer` in `src/components/dashboard/OfferPanel.tsx` | `offerId`, `machineId`, `taskId` (added in this review), `offer.invoiceId` | No link to offer lines, parts or actual work; allowed even when the linked task was or will be invoiced |
| Direct sale | `handleSell` in `src/components/inventory/InventoryDirectSale.tsx` | None to the sale line | Random `customerId`; stock and invoice are written separately |

### 2.2 Storage, display and archive

- **Types:** `Invoice`, `InvoiceItem` in `src/types/index.ts`. No invoice number, project, discount, creator, approver or archive fields.
- **Storage:** `useInvoices` (`src/hooks/useInvoices.ts`) in localStorage key `invoices`. `updateInvoice` is never called, so every invoice stays `draft`.
- **List:** `src/pages/Invoices.tsx` (`filteredInvoices`, `openView`, `handleDownloadPdf`). Search, date filter, preview, PDF. No links to sources.
- **Archive:** `src/pages/Archive.tsx` (`getOfferById`, `getInvoiceByOffer`). Shows the same records and links only offer ↔ invoice, taking the first match.
- **PDF:** `generateInvoicePdf` in `src/utils/invoicePdf.ts`. All lines appear as parts with unit "Styk"; customer address, account, bank and company details are hardcoded; the payment ID is derived from the internal ID; no pagination.
- **Access:** `/invoices` and `/arkiv` in `src/App.tsx` have no role guard.
- **Amounts:** floating point, unrounded. VAT is 0 by design for Greenland.

### 2.3 PostgreSQL

`Invoice` and `InvoiceTimeLine` in `database/prisma/schema.prisma`. `@@unique([companyId, invoiceNumber])` is good. `@@unique([invoiceId, timeEntryId])` still allows the same entry on two invoices. `TimeEntry.invoiceId` duplicates the line relation. There are no material lines, no link to offers or tasks, and no endpoints.

## 3. Traceability coverage

### From an invoice

| Item | Today |
|---|---|
| Customer | Name only |
| Project / work order number | Absent (internal `taskId` only, not shown) |
| Machine | `machineId` stored, not shown |
| Original quotation | Stored; shown in archive |
| Approved time entries | IDs stored; approval not required; not shown |
| Employees | Only by looking up the time entry, which can be deleted |
| Materials | Line text; for task invoices `partId` is a usage ID, not the stock item |
| Travel, transport, equipment charges | Absent |
| Prices and discounts | Unit price copied; no discounts |
| Approval history | Absent |
| Invoice number and date | Date only |

### From a task

| Item | Today |
|---|---|
| Invoiced? | `task.status === 'invoiced'` |
| Which invoice | `task.invoiceId`; the button opens the full list |
| Remaining hours / materials | Not tracked |
| Total approved billable value | Not tracked |
| Partial or full | Not tracked |

### Capabilities

| Capability | Frontend | Schema |
|---|---|---|
| Partial invoicing | Selection possible, remainder lost | No |
| Multiple invoices per project | No | Indirectly via time lines |
| Multiple work orders per invoice | No | Indirectly via time lines |
| Credit notes / corrections | No | `void` status only |
| Price snapshots | Copied values, mutable | Rate copied on line |
| Duplicate billing prevention | UI hides a button | Per invoice only |
| Accounting integration | No | No |

## 4. Files and functions to change

| Location | Change |
|---|---|
| `TaskWorkflow.tsx` entry filter | Use `taskId` instead of `description.includes(task.title)` |
| `TaskWorkflow.tsx` `stopWorking` | Separate stopping a timer from completing a task |
| `TaskWorkflow.tsx` `approveTask`, `generateInvoice` | Server-side approval; only approved sources; derived billing state |
| `InvoiceGenerator.tsx` `buildInvoiceItems` | Server-side calculation in decimals with rounding |
| `OfferPanel.tsx` `createInvoiceFromOffer`, `createProjectFromOffer`, `handleDeleteOffer` | One billing path per work order; block deletion of linked offers |
| `InventoryDirectSale.tsx` `handleSell` | Single transaction linking movement and invoice line |
| `useInvoices.ts`, `Invoices.tsx`, `Archive.tsx`, `InvoicePreview.tsx` | API client, source links, lifecycle actions |
| `invoicePdf.ts` | Company and customer snapshots, correct units, pagination |
| `timeEntryUtils.ts` `saveTimeEntry`, `deleteTimeEntry` | Lock billed entries |
| `App.tsx` | Finance/leader guard |
| Prisma `Invoice`, `InvoiceTimeLine`, `TimeEntry`, `Task`, `Offer`, `Customer`, `InventoryPart` | See below |

## 5. Proposed data model

Keep `InvoiceTimeLine` until existing data is checked, then replace it with generic lines in a new migration.

- **Project**: `companyId`, `number`, `customerId`, `managerUserId`, `offerId?`, `status`, `completedAt`.
- **WorkOrder**: `companyId`, `number`, `projectId?`, `customerId?`, `machineId?`, `offerId?`, `responsibleUserId`, `billingMode` (time_and_material, fixed_price, non_billable), `status`, `completedAt`, `approvedAt`, `approvedByUserId`, `billingHoldReason`. Tasks belong to a work order.
- **BillableItem**: one row per chargeable source. `sourceType` (time, material, travel, equipment, fixed, rental, other), typed nullable FKs with a CHECK that exactly one is set, `workOrderId`, `quantity`, `unit`, `unitPrice`, `unitCost`, `discount`, `currency`, `approvedAt`. Snapshots are frozen at approval.
- **Invoice**: add `kind` (invoice, credit_note), `creditsInvoiceId`, `customerSnapshot`, `sellerSnapshot`, `approvedByUserId`, `finalizedAt`, `archivedAt`, `externalSystem`, `externalId`, `syncStatus`. Assign the number at finalization from a locked per-company `NumberSequence`.
- **InvoiceLine**: `workOrderId`, `projectId`, `machineId`, description, quantity, unit, price, discount, tax, totals, and display snapshots (employee, date, numbers).
- **BillingAllocation**: `billableItemId`, `invoiceLineId`, `quantity`, `releasedAt`. This join gives traceability in both directions and supports partial billing.
- **ApprovalEvent** or `AuditLog` entries for every transition.

**Duplicate prevention:** create allocations in one transaction that locks the `BillableItem` rows (`SELECT … FOR UPDATE`) and checks that active allocations do not exceed the billable quantity. For whole-item billing add a partial unique index on `billable_item_id WHERE released_at IS NULL`. Require an idempotency key on create and finalize.

**Lifecycle:** `draft → pending_approval → finalized → sent → paid`. Finalized invoices are immutable. Corrections are credit notes; a full credit may release allocations for rebilling. Archiving sets `archivedAt` only.

**Work order billing state** is derived: `not_billable`, `awaiting_approval`, `uninvoiced`, `partially_invoiced`, `fully_invoiced`.

**Endpoints:** `GET /work-orders/:id/billing`, `GET /billing/uninvoiced`, `POST /invoices/drafts`, `POST /invoices/:id/approve`, `POST /invoices/:id/finalize`, `POST /invoices/:id/credit-notes`, `GET /invoices/:id/trace`.

**Accounting:** let the external accounting system remain the book of record at first. Export through an adapter with idempotency keys and import payment status.

## 6. Completed work that has not been invoiced

| Queue | Rule |
|---|---|
| Completed work orders / projects | Completed, billable, with open billable value |
| Approved hours | Approved billable minutes minus active allocations |
| Materials | Consumed, billable, not returned, not allocated |
| Rental periods | Ended or due periods without allocation |
| Drafts awaiting approval | Invoices in `pending_approval` |

Show three separate buckets: **awaiting approval**, **ready to invoice**, **in draft**. Exclude `non_billable` work, internal work, cancelled work and written-off items (write-off needs a reason and approval).

Dashboard fields: count of completed uninvoiced projects, total open value, days since `completedAt`, responsible manager, customer, and a delay reason chosen from a list (missing hours, awaiting customer PO, dispute, missing parts price, other) with a note.

Reminders: a daily server job reads per-company thresholds (default 3, 7, 14 days) from `CompanyNotificationSetting`. Day 3 and 7 go to the responsible manager; day 14 escalates to finance or management. A unique key `(companyId, workOrderId, threshold)` prevents repeats. Delivery uses the existing email outbox after its defects are fixed. Snoozing requires a reason.

## 7. Equipment rental invoicing

No rental functionality exists today.

- **RentalAgreement**: company, customer, number, status, site, billing frequency (advance/arrears; weekly/monthly), payment terms, deposit, discount.
- **RentalLine**: machine, planned start/end, actual on-hire and off-hire timestamps, rate plan.
- **RentalRate**: daily, weekly, monthly rates and the rule for combining them.
- **RentalCharge**: transport, mobilization, demobilization, damage, cleaning; one-off or recurring.
- **RentalExtension**: previous and new end date, approver.
- **RentalDeposit**: held, applied, refunded; kept apart from revenue.
- **RentalBillingPeriod**: line, period `[start, end)`, amount, link to `BillableItem`.
- **RentalEvent**: history of every change.

A scheduled job creates due periods and **draft** invoices only. Finance approves and finalizes. Off-hire stops accrual and produces a final prorated period. Prevent overlap with a PostgreSQL exclusion constraint `EXCLUDE USING gist (machine_id WITH =, period WITH &&) WHERE (released_at IS NULL)` (requires `btree_gist`), and a similar constraint against double-booking equipment.

## 8. Suggested order

1. Customers, work orders and independent time statuses.
2. Billable items and allocations.
3. Drafts, approval, numbering, finalization.
4. Trace views in both directions.
5. Credit notes.
6. Uninvoiced overview, then reminders.
7. Accounting export.
8. Rental.
