# Recurring Billing Design

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [Rental management](RENTAL_MANAGEMENT_DESIGN.md) · [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md) · [Architecture](SELF_HOSTED_ARCHITECTURE.md) · [Automation](AUTOMATION_ENGINE_DESIGN.md) · [Email](EMAIL_SERVICE_DESIGN.md) · [Invoice review](INVOICE_TRACEABILITY_REVIEW.md)

## 1. Purpose and starting point

A scheduled engine turns due rental periods and approved extras into **draft** invoices. People in finance review, approve and finalize them. The engine never finalizes or sends an invoice.

Existing today: `Invoice` and `InvoiceTimeLine` in `database/prisma/schema.prisma` with no API, a browser prototype in `src/hooks/useInvoices.ts`, and the email outbox (`EmailOutbox`, `CompanyNotificationSetting`, `backend/src/email/`). There is no scheduler, numbering or accounting link. This design uses `BillableItem`, `BillingAllocation`, `Invoice`, `InvoiceLine`, `NumberSequence`, `IdempotencyKey` and `FinancialAdjustment` from [FINANCIAL_TRACEABILITY_DESIGN.md](FINANCIAL_TRACEABILITY_DESIGN.md).

## 2. Data model

Same conventions as the rental design: `id`, `companyId`, `createdAt`, `updatedAt`, `@@unique([companyId, id])`, composite tenant FKs with `Restrict`, `Decimal(14,2)` money, `Decimal(14,3)` quantities, UTC timestamps and `@db.Date` business dates in `Company.timezone`.

```prisma
model BillingRun {
  runKey            String    // "scheduled:2027-04-01" or "manual:<idempotency key>"; @@unique([companyId, runKey])
  asOfDate          DateTime  @db.Date
  trigger           String    // scheduled, manual, off_hire
  status            BillingRunStatus // queued, running, completed, completed_with_errors, failed
  requestedByUserId String?
  startedAt         DateTime?
  finishedAt        DateTime?
  agreementsProcessed Int     @default(0)
  draftsCreated     Int       @default(0)
  errors            Json?     // [{ agreementId, code, message }]
}

model RentalBillingPeriod {
  agreementId       String
  rentalLineId      String
  rentalChargeId    String?   // null = rent; set = recurring charge
  rentalRateId      String?   // snapshot used for rent
  billingRunId      String
  cycleStart        DateTime  @db.Date // full cycle used as proration denominator
  cycleEnd          DateTime  @db.Date
  periodStart       DateTime  @db.Date // charged range [periodStart, periodEnd)
  periodEnd         DateTime  @db.Date
  dueDate           DateTime  @db.Date // date this period became billable
  isFinal           Boolean   @default(false)
  quantity          Decimal   @db.Decimal(14, 3)
  unit              String
  grossAmount       Decimal   @db.Decimal(14, 2)
  discountAmount    Decimal   @db.Decimal(14, 2)
  netAmount         Decimal   @db.Decimal(14, 2)
  calculation       Json      // rule, inputs and steps, for display and audit
  revision          Int       @default(1)
  supersedesPeriodId String?
  releasedAt        DateTime? // set only when superseded or fully credited for rebilling
  @@index([companyId, agreementId, periodStart])
}

model AccountingConnection {
  provider          String    // adapter key, e.g. "file_export"
  status            String    // active, disabled, error
  secretRef         String?   // reference to a server-side secret; never the secret itself
  settings          Json      // account, tax code and numbering mapping
  syncCursor        String?
  lastSyncedAt      DateTime?
}

model AccountingSyncJob {
  connectionId      String
  invoiceId         String?   // or depositId for deposit movements
  depositId         String?
  operation         String    // push_invoice, push_credit_note, push_deposit
  idempotencyKey    String    // @@unique([companyId, connectionId, idempotencyKey])
  status            String    // pending, in_progress, succeeded, failed, needs_review
  attempts          Int       @default(0)
  nextAttemptAt     DateTime?
  externalId        String?
  externalNumber    String?
  lastError         String?
}
```

`BillableItem` holds the source FK (`rentalBillingPeriodId` or `rentalChargeId`), so the link is stored once. `Invoice.rentalAgreementId` gives one agreement many invoices. `Invoice.billingRunId` and `Invoice.billingKey` identify generated drafts.

## 3. Schedule

Cycles come from the agreement's `billingFrequency` and `billingAnchor`. Monthly anniversary cycles keep the original day and clamp to month end (31 Jan → 28 Feb → 31 Mar).

| Timing | Period becomes billable on | Charged range |
|---|---|---|
| `advance` | Later of cycle start and `onHireDate` | Up to the earliest of cycle end, known `offHireDate` and a future `plannedEndDate` |
| `arrears` | Earlier of cycle end and `offHireDate` | Actual range in the cycle |
| `on_return` | `offHireDate` | Whole hire |

`RentalAgreement.nextBillingDate` is the earliest due date of any unbilled period or approved one-off charge. It is recomputed in the same transaction as delivery, extension, off-hire, charge approval and each run. It is null when nothing remains. After downtime the engine catches up cycle by cycle in order.

## 4. Billing run

A `JobSchedule` per company enqueues a daily `Job`, executed by `backend/src/jobs/worker.js` after local midnight. For each agreement with `nextBillingDate <= asOfDate`, one transaction:

1. Lock the agreement row (`SELECT … FOR UPDATE`) and re-read its lines.
2. Compute missing periods from the snapshot `RentalRate` and insert `RentalBillingPeriod` rows.
3. Create one `BillableItem` per period and per approved one-off `RentalCharge` not yet billed. Charges in `pending` are skipped and listed as a warning.
4. Create one draft `Invoice` for the agreement and due date, with one `InvoiceLine` and `BillingAllocation` per item.
5. Advance `nextBillingDate`, write `RentalEvent`, `AuditLog` (`actorUserId` null, `details.billingRunId`) and `DomainEvent`.

A failing agreement rolls back alone and is recorded in `BillingRun.errors`. A preview endpoint runs the same calculation without writing.

## 5. Traceability of each line

Every rental `InvoiceLine` stores `rentalAgreementId`, `rentalLineId`, `machineId`, `servicePeriodStart` and `servicePeriodEnd`, plus display snapshots of agreement number and equipment code. A CHECK requires all of them on rental lines. A one-off charge uses `[chargeDate, chargeDate + 1)`. The authoritative path is `InvoiceLine → BillingAllocation → BillableItem → RentalBillingPeriod | RentalCharge → RentalLine → RentalAgreement`, and the same path works in reverse. Rental lines are never merged across items or periods.

## 6. Review, approval and numbering

1. A finished run emits a `billing_run.completed` `DomainEvent`. Finance is notified once per run that created drafts or errors. With the automation engine this is the `finance.recurring_rental_billing` rule; before that, a direct `EmailOutbox` entry of type `billing_drafts_ready` (recipients in `CompanyNotificationSetting`, default role `finance`, key `billing_drafts_ready:<runId>`). Only one path is active.
2. Finance reviews the calculation and submits the draft: `draft → pending_approval`. Rejection returns it to `draft` with a reason.
3. `invoice:approve` records `approvedByUserId` and `approvedAt`. Any later edit clears the approval.
4. `invoice:finalize` requires approval, locks the `NumberSequence` row, assigns `invoiceNumber`, freezes snapshots and sets `finalized` in one transaction. Drafts have no number.
5. Finalization enqueues an `AccountingSyncJob`. Sending and payment move the invoice to `sent` and `paid`.

## 7. Invoiced and uninvoiced tracking

State is derived from active `BillingAllocation` rows:

| State | Rule |
|---|---|
| Uninvoiced | No active allocation |
| In draft | Allocated to a `draft` or `pending_approval` invoice |
| Invoiced | Allocated to a `finalized`, `sent` or `paid` invoice |

`GET /rental-agreements/:id/billing` returns totals per state, billed-through date per line, pending extras and the next period. Open rental items also appear in `GET /billing/uninvoiced`.

## 8. Extensions and off-hire

- **Extension.** Future cycles continue. If an advance period was cut short at the old end, the next run creates a supplementary period for `[oldEnd, cycleEnd)`. The same applies once an overdue line passes that end without off-hire. Existing periods are untouched.
- **Off-hire in arrears.** Enqueues a run that bills `[cycleStart, offHireDate)` with `isFinal`.
- **Off-hire, period still in draft.** The draft line is removed, its allocation and period are released, and a superseding period is generated.
- **Off-hire, period finalized.** The original stays. A `FinancialAdjustment` and a draft credit note cover the unused amount.
- **Backdated off-hire** across several finalized periods produces one credit note per affected invoice and needs `invoice:credit`.
- Extras approved after the final period, such as damage found at return, go on a supplementary draft.

## 9. Duplicate prevention

| Layer | Mechanism |
|---|---|
| Run | Unique `(companyId, runKey)`; one active run per company via a partial unique index |
| Concurrency | Agreement row lock, then `BillableItem` locks in ID order |
| Periods | `EXCLUDE USING gist (company_id WITH =, rental_line_id WITH =, daterange(period_start, period_end, '[)') WITH &&) WHERE (released_at IS NULL AND rental_charge_id IS NULL)`; the same on `rental_charge_id` for recurring charges |
| Sources | Unique `BillableItem.rentalBillingPeriodId` and `BillableItem.rentalChargeId` |
| Allocation | Partial unique index on `billable_item_id WHERE released_at IS NULL AND exclusive` for whole-item billing |
| Drafts | Partial unique `(companyId, billingKey)` while the draft is open; key = agreement + hash of the sorted billable item IDs |
| API | `Idempotency-Key` required on run, approve, finalize and credit; stored in `IdempotencyKey` with a request hash |
| External | Stable `AccountingSyncJob.idempotencyKey` = `<invoiceId>:<operation>` |

## 10. Corrections and credit notes

Finalized invoices are immutable. A correction is an `Invoice` with `kind = credit_note`, `creditsInvoiceId`, and `creditsInvoiceLineId` on each line. It carries the same rental references and its own number from `NumberSequence`.

- **Partial credit** reduces the amount. The allocation stays active and total credits cannot exceed the original line.
- **Full credit with rebill** releases allocations and periods when the credit note is finalized, so corrected periods can be generated.
- **Full credit without rebill** keeps the allocations so the item is not billed again.
- Undercharges are billed as a new approved `RentalCharge` created through an approved `FinancialAdjustment`.

## 11. Proration

`d` = charged days, `D` = days in the full cycle, `R` = rate per cycle. Amounts use decimal arithmetic and round half-up to 2 decimals once per line. Because `InvoiceLine.unitPrice` has 2 decimals, a prorated line is stored as quantity 1 at the prorated amount, with the days in the description and `calculation`.

| Rule | Amount |
|---|---|
| `actual_days` | `R × d / D` |
| `fixed_30` | `R` if `d = D`, else `min(R, R × d / 30)` |
| `daily_rate_capped` | `min(R, dailyRate × d)` |
| `full_period` | `R` if `d > 0` |

`best_rate` prices the range with the cheapest mix of months, weeks and days. `minimumDays` raises `d` on the first period only. Examples are in DKK with 0 VAT.

1. **Mid-month start.** R = 6,200, on hire 17 March 2027, range `[17 Mar, 1 Apr)`, d = 15, D = 31. `actual_days`: 6,200 × 15/31 = **3,000.00**. `fixed_30`: 6,200 × 15/30 = **3,100.00**.
2. **Rounding and discount.** R = 5,000, d = 11, D = 31, 10% discount. Gross 1,774.1935 → 1,774.19. Discount 177.419 → 177.42. Net **1,596.77**.
3. **Weekly.** R = 2,800, d = 3: 2,800 × 3/7 = **1,200.00**.
4. **Capped daily.** Daily 450, weekly 2,500, d = 6: min(2,500, 2,700) = **2,500.00**.
5. **Best rate.** Daily 500, weekly 2,500, monthly 8,000, d = 10: one week + 3 days = **4,000.00**. At d = 24 the mix costs 9,000, so the monthly **8,000.00** applies.
6. **Early off-hire after advance billing.** April billed at 6,000 (D = 30). `offHireDate` = 19 April, so 18 days used = 3,600.00. Credit note **2,400.00**.
7. **Extension inside a cycle.** April advance billed `[1 Apr, 11 Apr)` = 2,000.00 of 6,000. Extension beyond April adds `[11 Apr, 1 May)` = **4,000.00**.
8. **Split rounding.** When a cycle is split, the piece that completes it takes the remainder: R = 1,000, D = 30, three 10-day pieces = 333.33 + 333.33 + **333.34**.

## 12. Accounting integration

The external accounting system remains the book of record. The core depends only on this interface; each vendor is one adapter, and a CSV/file adapter comes first.

```js
// AccountingAdapter
capabilities();                          // { idempotentPush, lookupByReference, assignsNumbers, payments }
upsertCustomer(customer, key);           // -> { externalId }
pushInvoice(invoice, key);               // -> { externalId, externalNumber }
pushCreditNote(creditNote, key);
pushDeposit(deposit, key);
findByReference(key);                    // -> external document or null
pullPaymentStatus(cursor);               // -> { changes, cursor }
```

Jobs are inserted in the finalization transaction and sent outside it. After a timeout the worker calls `findByReference` before retrying; if the vendor supports neither idempotent push nor lookup, the job stops in `needs_review`. Retries back off exponentially. If the vendor assigns the legal number, Maskiina's number is an internal reference and `externalNumber` is shown to users. Paid status sets `paid`. Mismatched totals go to `needs_review`.

## 13. Permissions and API

Base `/api/v1`, `{ success, data }`, enforced by `requirePermission`. Defaults: `finance` and `admin`.

| Endpoint | Permission |
|---|---|
| `GET /billing/runs`, `GET /billing/runs/:id`, `GET /billing/uninvoiced` | `billing:read` |
| `GET /rental-agreements/:id/billing`, `GET /rental-agreements/:id/billing-periods` | `billing:read` |
| `POST /billing/runs/preview`, `POST /billing/runs`, `POST /invoices/:id/submit` | `billing:run` |
| `POST /invoices/:id/approve`, `POST /invoices/:id/reject` | `invoice:approve` |
| `POST /invoices/:id/finalize` | `invoice:finalize` |
| `POST /invoices/:id/credit-notes` | `invoice:credit` |
| `GET /accounting/sync-jobs` / `POST /accounting/sync-jobs/:id/retry` | `billing:read` / `invoice:finalize` |
| `PUT /accounting/connection` | admin only (`requireAdmin`) |

## 14. Audit

Every run, generated period, draft edit, approval, rejection, finalization, credit and sync outcome calls `recordAuditLog` in the same transaction, with before/after values, reason and `billingRunId`. `calculation` on each period preserves the inputs used.

## 15. Open owner decisions

1. Default proration rule and whether unused advance rent is refunded.
2. Whether the approver and the finalizer must be different people.
3. Invoice number format and whether credit notes share the series.
4. Which accounting system, and which system issues the legal invoice number.
5. One invoice per agreement, or consolidated per customer.
6. Whether pending extras should hold back the whole draft.

## 16. Implementation tasks

- **P3-10** Recurring billing engine.
- **P3-11** Billing approval UI and corrections.
- **P2-5** Accounting integration.
- Depends on P1-11, P1-12, P1-13, P1-14, P1-15, P1-18, P3-1, P3-8. See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).
