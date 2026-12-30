# AI Assistants Roadmap

This is a design. No AI integration has been built.

## 1. Readiness

The assistants should wait. Today the API exposes machines, users, QR codes and a limited time-entry flow. Tasks, inventory, invoicing and KPIs have no endpoints, and the data shown in the UI is in browser storage. An assistant built now would have almost nothing reliable to read.

## 2. Architecture

```
User → Assistant API → Orchestrator → Model
                           ↓
                     Tool gateway (auth context, allowlist, limits)
                           ↓
                 Existing domain services → PostgreSQL
                           ↓
              Proposed action → Human approval → Domain service
```

1. The orchestrator runs with the signed-in user's `auth` context. `companyId` comes only from the verified token and is never a tool argument.
2. The model has no SQL or database access. It calls a fixed set of typed, read-only tools that wrap domain services.
3. Each tool checks the same permission as the corresponding endpoint, on every call.
4. Tools return records with `{type, id, label, url}`. Answers must cite them, and the server drops or flags claims without valid citations.
5. Numbers come from deterministic queries. The model explains and prioritizes.
6. Write intentions create an `AssistantProposal` (payload, sources, expiry). A person with the right permission approves it, and the domain service revalidates before executing. This is mandatory for financial transactions, payroll exports, purchases and stock adjustments.
7. Conversations, caches and any search index are partitioned by company. No cross-company retrieval.
8. Free text from records is treated as untrusted input. Minimize personal data, especially pay rates.
9. Log tool calls, sources, proposals and approvals in `AuditLog`.
10. Keep the model provider behind an interface so a self-hosted or contracted EU-hosted model can be chosen. Each company opts in.

## 3. Assistants

### Workshop Manager Assistant (leader)

| Capability | Available today | Missing |
|---|---|---|
| Daily overview | `GET /machines`, `GET /time-entries/queue` | Work order and task APIs |
| Prioritization | Heuristic in `src/utils/taskSuggestionUtils.ts` (client) | Server-side scoring |
| Technician allocation | `GET /users`, `TaskAssignee` table | Assignment API, skills, schedules |
| Missing time registrations | `GET /time-entries/active` (own only) | Team listing, expected hours |
| Pending approvals | `GET /time-entries/queue` | – |
| Upcoming deadlines | `Task.dueDate` table | Task API |
| Waiting for parts | `awaiting_parts` status | Reservations, purchase orders |
| Uninvoiced work | – | Billing core |
| Service/lubrication reminders | `docs/REMINDERS_DESIGN.md` | Maintenance plans |
| Daily/weekly reports | Email outbox | Report service, scheduler |

### Warehouse Manager Assistant (warehouse role)

| Capability | Available today | Missing |
|---|---|---|
| Minimum stock | `minimumStockLevel` column | Inventory API |
| Reorder suggestions | – | Lead times, usage history |
| Purchasing, supplier follow-up | – | Purchasing module |
| Availability and reservations | `quantityInStock` column | Reservations |
| Consumed, not invoiced | `TimeEntryPart` table | Billing allocations |
| Discrepancies | UI stocktake without history | Stocktake records, ledger |
| Stock value | UI only | Cost fields |
| Turnover | – | Ledger and valuation history |

### Technical Manager Assistant (management)

| Capability | Available today | Missing |
|---|---|---|
| Operational overview | Machine and task time history endpoints | Aggregates |
| KPI reporting | – | KPI service |
| Financial follow-up, revenue leakage | – | Billing core |
| Workshop performance | – | Capacity and completion data |
| Compliance | – | Compliance module |
| Maintenance planning | `MaintenanceRecord` table | Plans |
| Project profitability | – | Projects and costs |
| Management reports | – | Report service |

## 4. Roadmap

1. **Deterministic digests.** Scheduled summaries and rule-based alerts without a model. These deliver much of the value early.
2. **Platform.** Tool gateway, proposal queue, audit, evaluation set, tenant-isolation tests.
3. **Workshop assistant, read-only.** Start with pending approvals and deadlines.
4. **Warehouse assistant** after inventory and purchasing.
5. **Technical manager assistant** after KPIs have several months of data.
6. **Proposals with approval**, one action type at a time.

## 5. Acceptance criteria

- A user of company A can never retrieve company B data through any tool, cache or conversation.
- A tool refuses what the same user could not do in the UI.
- Every recommendation links to source records.
- No financial, payroll, purchasing or stock change happens without recorded human approval.
- The assistant says when data is missing.
