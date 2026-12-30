# KPI Roadmap

**No KPI can currently be calculated reliably for the business.** Operational data lives in individual browsers, and the PostgreSQL tables that could support some KPIs are either unfilled or lack fields. Do not show KPI figures until their source data is on the server.

## Rules for all KPIs

- Calculate on the server, scoped to one company and the caller's permissions.
- Use the company time zone and state the period.
- Return `coverage` (share of records with required data). Below an agreed threshold, show "insufficient data".
- Every figure links to the underlying records.
- Formulas below are proposals for management to confirm.

## Priority

1 = with the pilot or invoicing core, 2 = after maintenance and billing data, 3 = needs additional data collection, 4 = depends on a future module.

| KPI | Priority | Reliable today |
|---|---|---|
| Billable hours | 1 | Partly. The field exists, but everything defaults to billable and the UI does not feed it. |
| Non-billable hours | 1 | Partly, same limits. |
| Completed work orders | 1 | No. |
| Overdue work orders | 1 | No. |
| Uninvoiced work value | 1 | No. |
| Stock value | 1 | Only locally in the browser. |
| Employee utilization | 2 | No. |
| Time from completion to invoicing | 2 | No. |
| Maintenance compliance | 2 | No. |
| Machine downtime | 2 | No. |
| Maintenance costs | 2 | No. |
| Workshop capacity | 3 | No. |
| MTBF | 3 | No. |
| MTTR | 3 | No. |
| Inventory turnover | 3 | No. |
| Project profitability | 3 | No. |
| Rental revenue | 4 | No. |

## Definitions

### Billable hours

- **Formula:** Σ billable minutes of approved entries ÷ 60
- **Required data:** Approved entries, billable split
- **Existing sources:** `TimeEntry.billableMinutes`
- **Missing fields/models:** None essential; work category helps
- **Required endpoint:** `GET /reports/time?groupBy=`
- **Reliable today:** Partly. The field exists, but everything defaults to billable and the UI does not feed it.

### Non-billable hours

- **Formula:** Σ non-billable minutes of approved entries ÷ 60
- **Required data:** Same
- **Existing sources:** `TimeEntry.nonBillableMinutes`
- **Missing fields/models:** Reason/category
- **Required endpoint:** `GET /reports/time`
- **Reliable today:** Partly, same limits.

### Employee utilization

- **Formula:** Billable hours ÷ available hours
- **Required data:** Contract hours, absence
- **Existing sources:** None for availability
- **Missing fields/models:** `EmployeeSchedule`, `Absence`
- **Required endpoint:** `GET /reports/utilization`
- **Reliable today:** No.

### Workshop capacity

- **Formula:** Σ available hours − planned remaining hours
- **Required data:** Schedules, estimates, progress
- **Existing sources:** `Task.estimatedHours`
- **Missing fields/models:** Schedules, skills, planned dates
- **Required endpoint:** `GET /reports/capacity`
- **Reliable today:** No.

### Completed work orders

- **Formula:** Count of work orders with `completedAt` in period
- **Required data:** Completion timestamp
- **Existing sources:** `Task.completedAt` (no API)
- **Missing fields/models:** `WorkOrder.completedAt`
- **Required endpoint:** `GET /reports/work-orders`
- **Reliable today:** No.

### Overdue work orders

- **Formula:** Count open with due date < now
- **Required data:** Due date, status
- **Existing sources:** `Task.dueDate`, `status`
- **Missing fields/models:** `WorkOrder.dueDate`
- **Required endpoint:** `GET /reports/work-orders?overdue=true`
- **Reliable today:** No.

### Uninvoiced work value

- **Formula:** Σ open billable quantity × net price
- **Required data:** Billable items, allocations
- **Existing sources:** Approved `TimeEntry` rows; customer rate defaults to null
- **Missing fields/models:** `BillableItem`, `BillingAllocation`
- **Required endpoint:** `GET /billing/uninvoiced`
- **Reliable today:** No.

### Time from completion to invoicing

- **Formula:** Mean (and median) of first finalized invoice date − completion date
- **Required data:** Both timestamps linked
- **Existing sources:** `Task.completedAt`, `Invoice.issueDate`
- **Missing fields/models:** `Invoice.finalizedAt`, link to work order
- **Required endpoint:** `GET /reports/billing-lag`
- **Reliable today:** No.

### Maintenance compliance

- **Formula:** Occurrences done on time ÷ occurrences due
- **Required data:** Plans and occurrences
- **Existing sources:** None
- **Missing fields/models:** `MaintenancePlan`, `MaintenanceOccurrence`
- **Required endpoint:** `GET /reports/maintenance`
- **Reliable today:** No.

### Machine downtime

- **Formula:** Σ overlap of downtime intervals with period
- **Required data:** Start/end, planned flag
- **Existing sources:** None (`Machine.status` has no history)
- **Missing fields/models:** `DowntimeEvent`
- **Required endpoint:** `GET /reports/downtime`
- **Reliable today:** No.

### MTBF

- **Formula:** Operating hours ÷ number of failures
- **Required data:** Operating time, failures
- **Existing sources:** None
- **Missing fields/models:** `MeterReading`, failure flag on work order
- **Required endpoint:** `GET /reports/reliability`
- **Reliable today:** No.

### MTTR

- **Formula:** Σ active repair time ÷ number of repairs
- **Required data:** Repair start/end
- **Existing sources:** `Task.startedAt/completedAt`
- **Missing fields/models:** Failure flag, repair intervals
- **Required endpoint:** `GET /reports/reliability`
- **Reliable today:** No.

### Maintenance costs

- **Formula:** Labour cost + parts cost + external cost
- **Required data:** Cost snapshots
- **Existing sources:** `hourlyRateInternal` (defaults 0); `TimeEntryPart.unitPrice`
- **Missing fields/models:** `unitCost`, work type, external costs
- **Required endpoint:** `GET /reports/maintenance-cost`
- **Reliable today:** No.

### Inventory turnover

- **Formula:** Cost of goods used ÷ average stock value
- **Required data:** Movement ledger, valuation
- **Existing sources:** None in DB; UI sales lines omit workshop use
- **Missing fields/models:** `StockMovement.unitCost`, valuation snapshots
- **Required endpoint:** `GET /reports/inventory-turnover`
- **Reliable today:** No.

### Stock value

- **Formula:** Σ quantity × unit cost
- **Required data:** Quantities, costs
- **Existing sources:** UI `purchasePrice`; DB has no price
- **Missing fields/models:** `InventoryPart.unitCost`
- **Required endpoint:** `GET /reports/stock-value`
- **Reliable today:** Only locally in the browser.

### Rental revenue

- **Formula:** Σ net finalized rental lines in period
- **Required data:** Rental billing
- **Existing sources:** None
- **Missing fields/models:** Rental models
- **Required endpoint:** `GET /reports/rental`
- **Reliable today:** No.

### Project profitability

- **Formula:** (Revenue − direct costs) ÷ revenue
- **Required data:** Revenue and all costs per project
- **Existing sources:** None
- **Missing fields/models:** `Project`, cost snapshots, external costs
- **Required endpoint:** `GET /reports/profitability`
- **Reliable today:** No.

## Implementation

Start with SQL views behind a reporting service. Add nightly snapshot tables when volume requires it. Each KPI gets fixture-based tests, including the empty and partial-data cases. Capture downtime and completion timestamps early, because history cannot be reconstructed later.
