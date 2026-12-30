# Financial Traceability Design

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [Invoice review](INVOICE_TRACEABILITY_REVIEW.md) · [Handover §6](DEVELOPER_HANDOVER.md) · [Time registration design](TIME_REGISTRATION_PRODUCTION_DESIGN.md) · [Rental](RENTAL_MANAGEMENT_DESIGN.md) · [Recurring billing](RECURRING_BILLING_DESIGN.md) · [Architecture](SELF_HOSTED_ARCHITECTURE.md)

## 1. Problem in the existing code

`TimeEntryStatus` in `database/prisma/schema.prisma` mixes approval, payroll, invoicing and archiving in one column.

- The rules in §13 of [TIME_REGISTRATION_PRODUCTION_DESIGN.md](TIME_REGISTRATION_PRODUCTION_DESIGN.md) export only `approved` entries, so an entry invoiced first can never be paid. Archiving overwrites the earlier state.
- `adminOverride` in `backend/src/services/timeEntryService.js` accepts any status, including `invoiced`, with no linked record.
- Every transition checks state before `prisma.$transaction` and then updates by `id` alone, so two concurrent approvals can both succeed.
- `stopTimer` leaves the entry `active`; `TECHNICIAN_EDITABLE_STATUSES` in `backend/src/utils/timeEntryRoles.js` includes `submitted`; `approveTimeEntry` defaults `hourlyRateInternal` to 0.
- `@@unique([payrollExportId, timeEntryId])` and `@@unique([invoiceId, timeEntryId])` allow the same entry in several exports or invoices.

Where this document differs from the July 2026 time design, this document is the intended target.

## 2. Independent states on TimeEntry

| Field | Values | Set by |
|---|---|---|
| `approvalStatus` | `draft`, `running`, `submitted`, `correction_requested`, `approved`, `rejected` | Time workflow |
| `payrollStatus` | `not_eligible`, `eligible`, `exported`, `adjusted` | Derived from payroll lines |
| `billingStatus` | `not_billable`, `unbilled`, `partially_billed`, `billed` | Derived from billing allocations |
| `archivedAt`, `archivedByUserId` | Timestamp or null | Archive action |

**Approval.** `running → draft` on stop, which frees the user for a new timer. `draft | correction_requested → submitted`. `submitted → approved | rejected | correction_requested`. Owners edit only in `draft` and `correction_requested`. Each transition is a conditional update (`WHERE id = ? AND company_id = ? AND approval_status = ?`) inside the transaction; zero rows means 409.

**On approval**, in one transaction: snapshot rates from `RateCard` (fail if a required rate is missing), set `payrollStatus = eligible`, and create a `BillableItem` with `billingStatus = unbilled` when `billableMinutes > 0` and the work order is billable.

**Payroll.** `exported` when the original `PayrollExportLine` belongs to a finalized export. `adjusted` once an approved payroll `FinancialAdjustment` exists. A draft export reserves the entry through its line.

**Billing.** Count only active allocations on `finalized`, `sent` or `paid` invoices: none = `unbilled`, some = `partially_billed`, all = `billed`. Draft allocations reserve quantity and are shown as "in draft".

**Independence.**
- Invoicing never reads or writes `payrollStatus`. Payroll export never reads or writes `billingStatus`. Invoiced hours stay payable, and exported hours stay billable.
- Archiving is allowed for `approved` and `rejected` and sets only `archivedAt`. Payroll and billing candidate queries ignore `archivedAt`. Operational lists hide archived rows unless `includeArchived=true`.
- CHECK: `approval_status = 'approved' OR (payroll_status = 'not_eligible' AND billing_status = 'not_billable')`.
- The two derived columns are caches written in the same transaction as their source rows. No endpoint sets them directly. A nightly job reports drift.

## 3. Core data model

Every new model has `id` (UUID), `companyId`, `createdAt`, `updatedAt` and `@@unique([companyId, id])`. All FKs are composite `(companyId, xId)` with `onDelete: Restrict`. Money `Decimal(14,2)`, quantities `Decimal(14,3)`, UTC timestamps, `@db.Date` business dates in `Company.timezone`. Common fields are omitted below.

```prisma
model Project     { number String; customerId String; managerUserId String; offerId String?; status String; completedAt DateTime? }
model WorkOrder   { number String; projectId String?; customerId String?; machineId String?; offerId String?
                    responsibleUserId String; billingMode String /* time_and_material, fixed_price, non_billable */
                    status String; completedAt DateTime?; approvedAt DateTime?; approvedByUserId String?; billingHoldReason String? }
model RateCard    { kind String /* cost, sale */; userId String?; customerId String?; workOrderId String?; category String?
                    hourlyRate Decimal; currency String; validFrom DateTime; validTo DateTime? }

model BillableItem {
  sourceType      String   // time, material, travel, equipment, fixed, rental, other
  timeEntryId     String?  // exactly one source FK is set (CHECK num_nonnulls(...) = 1)
  timeEntryPartId String?
  stockMovementId String?
  offerLineId     String?
  sourceWorkOrderId String? // fixed price or manual work-order charge
  rentalBillingPeriodId String?
  rentalChargeId  String?
  adjustmentId    String?  // source for an approved undercharge
  customerId      String
  workOrderId     String?  // context; null for rentals and direct sales
  projectId       String?
  machineId       String?
  taskId          String?
  quantity        Decimal  // time is stored in minutes to avoid rounding drift
  unit            String
  unitPrice       Decimal  // per hour when unit = minute
  unitCost        Decimal?
  amount          Decimal  // authoritative net amount
  discountAmount  Decimal
  currency        String
  allowPartial    Boolean  @default(false)
  approvedAt      DateTime?
  writtenOffAt    DateTime?
  voidedAt        DateTime?
}

model Invoice {            // extends the existing model
  invoiceNumber   String?  // null until finalized; keep @@unique([companyId, invoiceNumber])
  kind            String   // invoice, credit_note
  status          String   // draft, pending_approval, finalized, sent, paid
  creditsInvoiceId String?
  rentalAgreementId String?
  billingRunId    String?
  billingKey      String?
  customerSnapshot Json?
  sellerSnapshot  Json?
  submittedAt DateTime?; approvedByUserId String?; approvedAt DateTime?; finalizedByUserId String?; finalizedAt DateTime?
  sentAt DateTime?; paidAt DateTime?; archivedAt DateTime?
  externalSystem String?; externalId String?; syncStatus String?
}
model InvoiceLine { invoiceId String; lineNumber Int; workOrderId String?; projectId String?; machineId String?
                    rentalAgreementId String?; rentalLineId String?; servicePeriodStart DateTime?; servicePeriodEnd DateTime?
                    creditsInvoiceLineId String?; description String; quantity Decimal; unit String; unitPrice Decimal
                    discountAmount Decimal; taxRate Decimal; lineTotal Decimal; displaySnapshot Json }
model BillingAllocation { billableItemId String; invoiceLineId String; quantity Decimal; amount Decimal
                    exclusive Boolean; releasedAt DateTime?; releasedByAdjustmentId String? }

model NumberSequence { scope String; prefix String; nextValue Int; padding Int } // @@unique([companyId, scope])
model IdempotencyKey { scope String; key String; requestHash String; responseStatus Int?; responseBody Json?
                    expiresAt DateTime } // @@unique([companyId, scope, key])
model FinancialAdjustment { domain String /* payroll, billing */; kind String /* correction, reversal, write_off */
                    timeEntryId String?; billableItemId String?; payrollExportLineId String?; invoiceLineId String?
                    minutesDelta Int?; quantityDelta Decimal?; amountDelta Decimal; reason String
                    status String /* requested, approved, applied, rejected */; requestedByUserId String; approvedByUserId String?
                    resultInvoiceId String?; resultPayrollExportLineId String? }

model PayrollPeriod { periodStart DateTime; periodEnd DateTime; status String /* open, closed */ }
model PayrollExport { payrollPeriodId String; finalizedAt DateTime?; fileChecksum String? } // added to existing
model PayrollExportLine { kind String /* original, adjustment */; adjustmentId String?; reversesLineId String?
                    releasedAt DateTime? } // added to existing
```

`Task.workOrderId`, `TimeEntry.workOrderId` and `Offer.customerId` are added. The last partial allocation of an item takes the remaining amount so cents always reconcile. Credit note lines reference the original line and create no allocations.

## 4. Bidirectional traceability

| Entity | Toward the invoice | Back from the invoice |
|---|---|---|
| Customer | `Invoice.customerId`, `WorkOrder`, `RentalAgreement` | Same FKs plus `customerSnapshot` |
| Offer | `WorkOrder.offerId`, `RentalAgreement.offerId`, `BillableItem.offerLineId` | Line → allocation → item → offer |
| Project, work order | `BillableItem.projectId/workOrderId` | `InvoiceLine.projectId/workOrderId` |
| Machine, task | `TimeEntry`, `BillableItem.machineId/taskId`, `RentalLine.machineId` | `InvoiceLine.machineId`, item → task |
| Time | `BillableItem.timeEntryId` → allocations | Allocation → item → entry → employee, approver |
| Materials | `TimeEntryPart` or `StockMovement` → item | Item → part → `InventoryPart` |
| Rentals | Period or charge → item | `InvoiceLine` rental FKs and service period |
| Invoice line, invoice | `BillingAllocation` | `BillingAllocation`, including released rows |
| Payroll export | `TimeEntry` → `PayrollExportLine` → export → period | Same path reversed |
| Audit log | `AuditLog (companyId, entityType, entityId)` | Collected for every node in the trace |

One consumption of material yields one item: when a `TimeEntryPart` has a `StockMovement`, the item points to the movement. An accepted offer converts once, and `billingMode` decides whether fixed price or actuals are billed. `TaskStatus.invoiced` and `OfferStatus.invoiced` are replaced by derived billing state. Linked records cannot be hard-deleted; existing `Cascade` and `SetNull` rules on these paths become `Restrict`.

## 5. Duplicate prevention

- **Allocations:** lock `BillableItem` rows in ID order with `FOR UPDATE` and require active quantity ≤ item quantity. A deferred constraint trigger enforces the same sum in the database. Whole items also get `UNIQUE (billable_item_id) WHERE released_at IS NULL AND exclusive`.
- **Sources:** partial unique index per source FK `WHERE voided_at IS NULL`, except `sourceWorkOrderId`, which is unique only for `sourceType = 'fixed'`.
- **Payroll:** `UNIQUE (company_id, time_entry_id) WHERE kind = 'original' AND released_at IS NULL`; replace the old per-export unique key. Each `adjustmentId` is used once.
- **Timers:** `UNIQUE (company_id, user_id) WHERE approval_status = 'running' AND deleted_at IS NULL`.
- **Numbers:** lock the `NumberSequence` row inside the finalizing transaction, so a rollback leaves no gap.
- **Requests:** `Idempotency-Key` is required on financial writes. The key row is inserted in the business transaction. Same key and hash replays the response; a different hash returns 422.
- **Immutability:** a trigger rejects changes to financial columns of finalized invoices, their lines and finalized payroll exports.

## 6. Corrections and reversals

| Situation | Handling |
|---|---|
| Approved, nothing reserved | Reopen to `correction_requested` with a reason; void the item; payroll returns to `not_eligible` |
| In a draft invoice or export | Remove from the draft (release the reservation), then reopen |
| Exported to payroll | `FinancialAdjustment` with a signed delta, applied as an adjustment line in the next open period |
| Invoiced | Credit note for reductions; a new `BillableItem` for undercharges |
| Full reversal for rebilling | Finalizing the credit note releases allocations; `billingStatus` is recomputed |
| Write-off | Approved adjustment with reason; excluded from uninvoiced totals |

Originals are never edited. An adjustment affects only its own domain, so crediting an invoice leaves pay unchanged. By default the requester cannot approve their own adjustment, subject to the self-approval decision. `PATCH /time-entries/:id/admin` no longer accepts status or financial fields.

## 7. API and permissions

Under `/api/v1` with `{ success, data }`, guarded by `requirePermission` in `backend/src/middleware/authorize.js`.

| Endpoint | Permission |
|---|---|
| `POST /time-entries/:id/approve`, `/reopen` | `time:approve` |
| `POST /time-entries/:id/archive`, `/unarchive` | `time:archive` |
| `GET /time-entries/payroll-candidates`, `POST /payroll-exports`, `POST /payroll-exports/:id/finalize` | `time:export_payroll` |
| `GET /billing/uninvoiced`, `GET /work-orders/:id/billing`, `GET /invoices/:id/trace`, `GET /time-entries/:id/trace` | `billing:read` |
| `POST /invoices/drafts` | `billing:run` |
| `POST /invoices/:id/approve` · `/finalize` · `/credit-notes` | `invoice:approve` · `invoice:finalize` · `invoice:credit` |
| `POST /financial-adjustments`, `POST /financial-adjustments/:id/approve` | `time:export_payroll` or `invoice:credit` by domain |

`requirePermission` lets `isCompanyAdmin` through, so separation-of-duties checks live in the service layer. Cost rates are hidden without payroll permission. Every transition calls `recordAuditLog({ tx, ... })` with the dimension, old and new value, reason and related IDs.

## 8. Migration from TimeEntryStatus

"B" below means `billed` if a live `InvoiceTimeLine` exists on a non-draft, non-void invoice, else `unbilled` if `billableMinutes > 0`, else `not_billable`. "P" means `exported` if a live `PayrollExportLine` exists, else `eligible`. Evidence in the line tables wins over the old status.

| Old `status` | `approvalStatus` | `payrollStatus` | `billingStatus` | `archivedAt` |
|---|---|---|---|---|
| `draft` | `draft` | `not_eligible` | `not_billable` | null |
| `active`, `endTime` null | `running` | `not_eligible` | `not_billable` | null |
| `active`, `endTime` set | `draft` | `not_eligible` | `not_billable` | null |
| `submitted` | `submitted` | `not_eligible` | `not_billable` | null |
| `correction_requested` | `correction_requested` | `not_eligible` | `not_billable` | null |
| `rejected` | `rejected` | `not_eligible` | `not_billable` | null |
| `approved` | `approved` | P | B | null |
| `exported_to_payroll` | `approved` | `exported` | B | null |
| `invoiced` | `approved` | P | `billed` | null |
| `archived`, was approved | `approved` | P | B | archive audit time, else `updatedAt` |
| `archived`, was rejected | `rejected` | `not_eligible` | `not_billable` | same |

For `archived`, recover the prior state from the latest audit row (`details.fromStatus` or `details.from`), then from `approvedAt`/`rejectedAt`.

**Hold for manual review** instead of guessing: `exported_to_payroll` or `invoiced` without a line; `invoiced` without a payroll line (it may have been paid outside the system); duplicates across exports or invoices; unapproved entries that have lines; unresolvable archived rows; more than one running timer per user. Held rows keep a `migrationHoldReason` and are excluded from both candidate lists.

**Steps**
1. Repair migrations (P0-2), back up, and run a dry-run report of counts and held rows.
2. Add the new columns as nullable and backfill in batches. Keep `status` read-only for comparison.
3. Switch `timeEntryService.js`, `timeEntryRoles.js`, `backend/src/validators/timeEntrySchemas.js`, `backend/src/routes/v1/timeEntries.routes.js` and `backend/tests/time_entries_api.test.js` in one release. Responses carry the new fields; a computed legacy `status` may be returned during transition but is never accepted as input.
4. Add NOT NULL, CHECK constraints and indexes. Reconcile counts and minutes per company.
5. With P1-9 and P1-11, create `PayrollPeriod`s and convert `InvoiceTimeLine` into `BillableItem`, `InvoiceLine` and `BillingAllocation`. Keep old `void` invoices as read-only legacy rows with their numbers and no active allocations. Until then the backfilled caches stand.
6. In a later migration drop `status`, `TimeEntry.payrollExportId`, `TimeEntry.invoiceId` and `InvoiceTimeLine`.

Rollback before step 6 restores the previous release while no new financial writes exist; afterwards restore from backup or fix forward. Browser data (`src/types/index.ts`: `active`, `completed`, `approved`, `rejected`, `archived`) is imported only if the owner asks, with `completed → submitted`.

## 9. Why this is design only

The execution instructions limit this phase to design. Splitting the status touches the schema, every time-entry transition in `backend/src/services/timeEntryService.js` and the API contract. It also depends on open owner decisions: who approves and who invoices, whether self-approval is allowed, and whether stopping work completes a task. A partial correction now would add a second, half-migrated state model beside the existing one.

This change did add one existing safeguard: a frontend role guard on `/invoices` and `/arkiv` in `src/App.tsx` that matches the navbar (`admin`, `leader`, `lagermand`). It only controls navigation in the browser. Server-side enforcement comes with the API above.

## 10. Open owner decisions

1. Who approves time and who may invoice; should `leader` and `lagermand` keep invoice access once `finance` exists?
2. May admins approve their own time? `approveTimeEntry` allows it today.
3. Does stopping work complete a task?
4. Rules for overtime, breaks, rounding and rates.
5. Which payroll and accounting systems, and whether existing browser data is migrated.
6. Retention period for financial records and audit logs.

## 11. Implementation tasks

- **P1-6** Independent statuses and locking. **P1-7** Time API. **P1-8** Rates. **P1-9** Payroll.
- **P1-5** Customers and work orders. **P1-10** Inventory. **P2-1** Offers.
- **P1-11** Invoicing core. **P1-12** Adjustments. **P1-13** Audit. **P1-15** Uninvoiced overview.
- Prerequisites: P0-2, P1-2, P1-3. See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).
