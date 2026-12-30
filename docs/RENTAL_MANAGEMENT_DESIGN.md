# Rental Management Design

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [Recurring billing](RECURRING_BILLING_DESIGN.md) · [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md) · [Architecture](SELF_HOSTED_ARCHITECTURE.md) · [Automation](AUTOMATION_ENGINE_DESIGN.md) · [Email](EMAIL_SERVICE_DESIGN.md) · [Public QR](PUBLIC_QR_ACCESS_DESIGN.md) · [Invoice review](INVOICE_TRACEABILITY_REVIEW.md)

## 1. Scope and starting point

The module covers rental of containers, forklifts, telehandlers, aerial platforms, and other construction and industrial equipment. Each rentable unit is individually identified and is one `Machine`. Bulk stock counted by quantity (for example scaffolding parts) is out of scope.

No rental code or tables exist. The design builds on these existing parts:

- `Machine`, `Customer`, `Offer`, `MachineDocument`, `QRCode`, `AuditLog` in `database/prisma/schema.prisma`.
- `requireAuth`, `requireTenant` and `requirePermission` in `backend/src/middleware/`.
- `recordAuditLog` in `backend/src/services/auditLogService.js`.
- The outline in §7 of [INVOICE_TRACEABILITY_REVIEW.md](INVOICE_TRACEABILITY_REVIEW.md).

`Customer` has no API and no billing address today; P1-5 supplies both. `Machine` has only `serialNumber` and the operational `MachineStatus`.

## 2. Conventions

Every model below has `id` (UUID, `gen_random_uuid()`), `companyId`, `createdAt`, `updatedAt`, `@@unique([companyId, id])` and a snake_case `@@map`. These are omitted for brevity, as are `@map`, `@db.Uuid`, relation fields and most indexes. Enums are written inline as comments.

- Every reference is a composite FK: `@relation(fields: [companyId, machineId], references: [companyId, id], onDelete: Restrict)` (P1-3).
- Money is `@db.Decimal(14, 2)`, quantities `@db.Decimal(14, 3)`, percentages `@db.Decimal(5, 2)` like the existing `OfferLine.taxRate`.
- Timestamps are UTC `@db.Timestamptz`. Business dates are `@db.Date`, interpreted in `Company.timezone`.
- All date ranges are half-open `[start, end)`. An end date is the first day not charged.
- `companyId` always comes from the token. Cross-company IDs return 404.

## 3. Data model

### Extensions to existing models

```prisma
// Machine
equipmentCode     String?   // internal equipment ID shown on agreements; @@unique([companyId, equipmentCode])
isRentable        Boolean   @default(false)
rentalCategory    String?   // container, forklift, telehandler, aerial_platform, construction, industrial
rentalClass       String?   // price class, e.g. "container-20ft", "forklift-3t"
// Customer (with P1-5 billing address and registration number)
defaultPaymentTermsDays Int?
```

`equipmentCode` and `rentalCategory` are required when `isRentable` is true. `MachineEquipment` (installed equipment) travels with its machine and is copied into the delivery inspection. A separately rented attachment is its own `Machine`.

### Models

```prisma
model RentalAgreement {
  agreementNumber   String    // from NumberSequence "rental_agreement"; @@unique([companyId, agreementNumber])
  customerId        String
  projectId         String?
  workOrderId       String?
  offerId           String?
  responsibleUserId String
  status            RentalAgreementStatus // draft, pending_approval, confirmed, active, off_hire, closed, cancelled
  siteName          String?
  siteAddress       String?
  customerReference String?   // customer PO
  currency          String    @default("DKK")
  billingFrequency  BillingFrequency // weekly, four_weekly, monthly, on_return
  billingTiming     BillingTiming    // advance, arrears
  billingAnchor     BillingAnchor    // calendar, anniversary
  billingAnchorDate DateTime? @db.Date
  nextBillingDate   DateTime? @db.Date // maintained by the billing engine
  paymentTermsDays  Int       @default(14)
  discountPercent   Decimal   @default(0) @db.Decimal(5, 2)
  depositRequired   Decimal   @default(0) @db.Decimal(14, 2)
  offHireNoticeDays Int       @default(0)
  customerSnapshot  Json?     // frozen at confirmation
  termsSnapshot     Json?
  approvedByUserId  String?
  approvedAt        DateTime?
  closedAt          DateTime?
  archivedAt        DateTime?
  version           Int       @default(1)
  @@index([companyId, status, nextBillingDate])
  @@index([companyId, customerId])
}

model RentalLine {
  agreementId       String
  lineNumber        Int       // @@unique([companyId, agreementId, lineNumber])
  machineId         String
  equipmentSnapshot Json      // equipmentCode, name, serialNumber, category, installed equipment
  status            RentalLineStatus // reserved, on_hire, off_hire, returned, cancelled
  plannedStartDate  DateTime  @db.Date
  plannedEndDate    DateTime? @db.Date // null = open-ended; updated only by an approved RentalExtension
  deliveredAt       DateTime?
  onHireDate        DateTime? @db.Date // first chargeable day
  offHireRequestedAt DateTime?
  offHireReference  String?
  offHireDate       DateTime? @db.Date // first non-chargeable day
  returnedAt        DateTime?
  replacesLineId    String?   // equipment swap
  @@index([companyId, machineId])
}

model RentalRate {
  // Catalogue row: rentalLineId null. Snapshot row: rentalLineId set, sourceRateId points to the catalogue row.
  rentalLineId      String?
  sourceRateId      String?
  customerId        String?   // customer-specific price
  machineId         String?
  rentalClass       String?   // CHECK: exactly one of machineId, rentalClass on catalogue rows
  currency          String    @default("DKK")
  dailyRate         Decimal?  @db.Decimal(14, 2)
  weeklyRate        Decimal?  @db.Decimal(14, 2)
  monthlyRate       Decimal?  @db.Decimal(14, 2)
  rateBasis         RateBasis // daily, weekly, monthly, best_rate
  prorationRule     ProrationRule // actual_days, fixed_30, daily_rate_capped, full_period
  minimumDays       Int       @default(1)
  discountPercent   Decimal   @default(0) @db.Decimal(5, 2)
  discountAmount    Decimal   @default(0) @db.Decimal(14, 2) // fixed amount per full period
  validFrom         DateTime  @db.Date
  validTo           DateTime? @db.Date
  overrideReason    String?
}

model RentalCharge {
  agreementId       String
  rentalLineId      String    // required so every invoice line traces to an item
  inspectionId      String?
  workOrderId       String?   // transport or repair work
  type              RentalChargeType // transport, mobilization, demobilization, damage, cleaning, fuel, insurance, other
  recurrence        ChargeRecurrence // one_off, per_period
  description       String
  quantity          Decimal   @db.Decimal(14, 3)
  unit              String
  unitPrice         Decimal   @db.Decimal(14, 2)
  discountAmount    Decimal   @default(0) @db.Decimal(14, 2)
  chargeDate        DateTime  @db.Date // one-off date, or first day for per_period
  chargeEndDate     DateTime? @db.Date
  status            RentalChargeStatus // pending, approved, rejected, cancelled
  approvedByUserId  String?
  approvedAt        DateTime?
}

model RentalExtension {
  rentalLineId      String
  previousEndDate   DateTime  @db.Date
  newEndDate        DateTime? @db.Date // null converts to open-ended
  reason            String?
  status            RentalExtensionStatus // requested, approved, rejected
  requestedByUserId String
  decidedByUserId   String?
  decidedAt         DateTime?
}

model RentalDeposit {        // append-only ledger, never revenue
  agreementId       String
  kind              DepositKind // received, applied, refunded, reversal
  amount            Decimal   @db.Decimal(14, 2) // CHECK amount > 0
  occurredOn        DateTime  @db.Date
  appliedInvoiceId  String?   // required when kind = applied
  reversesDepositId String?
  paymentReference  String?
  recordedByUserId  String
}

model RentalInspection {
  rentalLineId      String
  kind              InspectionKind // delivery, return, interim
  inspectedAt       DateTime
  inspectedByUserId String
  condition         ConditionGrade // good, fair, damaged, unusable
  meterHours        Decimal?  @db.Decimal(14, 3)
  fuelPercent       Int?
  checklist         Json      // category-specific items and installed equipment present
  damageNotes       String?
  customerSignatory String?
  signedAt          DateTime?
  followUpWorkOrderId String?
}

model RentalEvent {          // append-only business history
  agreementId       String
  rentalLineId      String?
  machineId         String?
  type              String    // confirmed, delivered, extended, off_hire, returned, repriced, ...
  occurredAt        DateTime
  actorUserId       String?
  data              Json
  @@index([companyId, agreementId, occurredAt])
}

model MachineAvailabilityBlock {
  machineId         String
  rentalLineId      String?
  workOrderId       String?
  reason            BlockReason // rental, maintenance, repair, transport, internal_use
  startsAt          DateTime  @db.Timestamptz
  endsAt            DateTime? @db.Timestamptz // null = unbounded
  releasedAt        DateTime?
}
```

**Relations.** `Customer` 1–n `RentalAgreement` 1–n `RentalLine` n–1 `Machine`. A line has one or more snapshot `RentalRate` rows, charges, extensions, inspections and one availability block. An agreement has many deposits, events and invoices (`Invoice.rentalAgreementId`). Billing reaches invoices through `RentalBillingPeriod` or `RentalCharge` → `BillableItem` → `BillingAllocation` → `InvoiceLine`.

## 4. Lifecycle

| Action | Effect |
|---|---|
| Create | Draft agreement with one or more lines. Drafts do not reserve equipment. |
| Confirm | In one transaction: require an active customer and at least one line, freeze customer, equipment and price snapshots, insert availability blocks, approve agreed charges, set `nextBillingDate`. |
| Deliver | Requires a delivery inspection. Sets `deliveredAt`, `onHireDate`, line `on_hire`, agreement `active`. |
| Extend | Approval moves `plannedEndDate` and the block end together. A conflict with a later booking returns 409. |
| Off-hire | Records the request, a reference and `offHireDate` (after `offHireNoticeDays`). Accrual stops. The equipment stays unavailable. |
| Return | Requires a return inspection. Sets `returnedAt`, ends the block, and for damaged equipment opens a repair block and work order. |
| Swap | Off-hire the old line and start a new line with `replacesLineId` on the same date. |
| Close | All lines returned or cancelled, all charges decided, all billable items invoiced, deposit balance zero. |
| Cancel | Only before any delivery. Releases blocks. |

Open-ended lines have no `plannedEndDate` and continue until off-hire. A fixed-term line past its end without off-hire is shown as overdue and keeps accruing. Agreement status follows its lines: `off_hire` once no line is reserved or on hire.

## 5. Pricing

**Resolution order** at the line's start date: customer + machine, customer + class, machine, class. No match blocks confirmation.

**Snapshot.** Confirmation copies the chosen rate into a line-owned `RentalRate`. Later catalogue changes never affect it. A negotiated price needs `rental:price` and `overrideReason`. Repricing an active line closes the current snapshot with `validTo` and adds a new one from the next unbilled period boundary. Snapshot validity ranges per line cannot overlap.

**Rates and periods.** `rateBasis` selects daily, weekly, monthly or the cheapest combination. Billing frequency is independent of rate basis, so a daily rate can be billed monthly. `on_return` billing is arrears only and is not allowed for open-ended lines. Partial periods follow `prorationRule`; formulas and examples are in [RECURRING_BILLING_DESIGN.md](RECURRING_BILLING_DESIGN.md).

**Discounts.** The agreement percentage is copied to each snapshot unless the line has its own. A fixed `discountAmount` applies per full period and is prorated with it. Discounts cannot make a line negative.

**Charges.** Transport, mobilization and demobilization agreed up front are approved with the agreement. Later extras start `pending`. A shared cost is assigned to one line or split across lines.

**Deposits.** Balance = received − applied − refunded, adjusted for reversals. Writes lock the agreement row and reject a negative balance. Applying a deposit settles an invoice as a payment and creates no `BillableItem`.

## 6. Availability

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE machine_availability_blocks ADD CONSTRAINT no_double_booking
  EXCLUDE USING gist (company_id WITH =, machine_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&) WHERE (released_at IS NULL);
```

The block starts at delivery time or local midnight of `plannedStartDate`. For a fixed term it ends at `plannedEndDate` plus a configurable turnaround. When a line is overdue or awaiting return, a daily job extends the block; if a later booking conflicts, the responsible user is notified. Delivery is refused while another line for that machine is still out. A machine is bookable only if `isRentable`, `status = active` and, once P3-3 exists, required `Certificate`s are valid. Planned maintenance from `MaintenancePlan` creates blocks. Violation `23P01` maps to 409 in `backend/src/middleware/errorHandler.js`.

## 7. History, documents and events

- `RentalEvent` is the user-facing timeline per agreement and machine. The same transaction writes an `AuditLog` row through `recordAuditLog({ tx, ... })`.
- Signed agreements, inspection photos and damage reports are `StoredFile`s attached with `DocumentLink` to the agreement, line or inspection (P2-3). These are added to the `DocumentLink` allowlist, and access requires `rental:read`.
- Rental customers, prices and condition reports never appear on the public QR profile.
- Lifecycle changes write `DomainEvent` rows (`rental.confirmed`, `rental.delivered`, `rental.extended`, `rental.off_hire`, `rental.returned`) for automation and email.

## 8. Permissions

Enforced with `requirePermission`. Default grants are a proposal for P1-2.

| Permission | Allows | Default roles |
|---|---|---|
| `rental:read` | View agreements, availability, history | admin, leader, finance, lagermand, technician, mechanic |
| `rental:write` | Drafts, delivery, off-hire, return, inspections, extension requests, pending charges | admin, leader, lagermand |
| `rental:price` | Catalogue rates, overrides, discounts, deposits | admin, finance |
| `rental:approve` | Confirm agreements, approve extensions and charges, close | admin, leader |

Prices are omitted from responses unless the caller also holds `rental:write`, `rental:price`, `rental:approve` or `billing:read`.

## 9. API

Base `/api/v1`, responses `{ success, data }`, Zod validation. Mutations accept `Idempotency-Key` and the current `version`.

| Endpoint | Permission |
|---|---|
| `GET /rental-agreements`, `GET /rental-agreements/:id`, `GET /rental-agreements/:id/events` | `rental:read` |
| `POST /rental-agreements`, `PATCH /rental-agreements/:id` (draft only) | `rental:write` |
| `POST /rental-agreements/:id/submit`, `POST .../cancel` | `rental:write` |
| `POST /rental-agreements/:id/confirm`, `POST .../close` | `rental:approve` |
| `POST /rental-agreements/:id/lines`, `PATCH /rental-lines/:id` | `rental:write` |
| `POST /rental-lines/:id/deliver`, `/off-hire`, `/return`, `/swap`, `/inspections` | `rental:write` |
| `POST /rental-lines/:id/extensions` / `POST /rental-extensions/:id/approve` | `rental:write` / `rental:approve` |
| `GET /rental-rates/quote`, `GET /rental-rates` | `rental:write` or `rental:price` |
| `POST /rental-rates`, `PUT /rental-lines/:id/rate` | `rental:price` |
| `POST /rental-lines/:id/charges` / `POST /rental-charges/:id/approve` | `rental:write` / `rental:approve` |
| `GET /rental-agreements/:id/deposits` / `POST` same path | `rental:read` / `rental:price` |
| `GET /rental-availability?from=&to=&category=`, `GET /machines/:id/rental-history` | `rental:read` |
| `POST /availability-blocks`, `POST /availability-blocks/:id/release` | `rental:write` |
| `GET /rental-agreements/:id/invoices` | `billing:read` |

## 10. Open owner decisions

1. Which equipment categories and price classes to start with, and the equipment ID and agreement number formats.
2. Default proration rule, minimum hire, and whether delivery and off-hire days are both charged.
3. Whether off-hire takes effect on request, after notice, or on physical return.
4. Who may discount, and above what limit a second approver is needed.
5. Whether deposits are used and how they are booked.
6. Whether an expired inspection certificate blocks rental.

## 11. Implementation tasks

- **P3-1** Rental core: agreements, lines, availability, lifecycle.
- **P3-8** Rental pricing, charges, deposits, inspections, documents.
- **P3-9** Rental UI.
- Depends on P1-2, P1-3, P1-4, P1-5, P1-11, P1-13, P2-3. Feeds P3-10. See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).
