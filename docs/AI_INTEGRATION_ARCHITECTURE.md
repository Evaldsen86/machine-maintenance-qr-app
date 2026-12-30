# AI Integration Architecture

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [AI assistants roadmap](AI_ASSISTANTS_ROADMAP.md) · [Self-hosted architecture](SELF_HOSTED_ARCHITECTURE.md) · [KPI roadmap](KPI_ROADMAP.md) · [Automation engine](AUTOMATION_ENGINE_DESIGN.md) · [Email service](EMAIL_SERVICE_DESIGN.md) · [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md) · [Recurring billing](RECURRING_BILLING_DESIGN.md)

## 1. Scope

[AI_ASSISTANTS_ROADMAP.md](AI_ASSISTANTS_ROADMAP.md) sets the principles, the three assistants and the rollout order. This document specifies how to build that design. Its readiness warning still holds: assistants wait until the underlying data is served by the backend.

- No model or provider is chosen. The same code must work with a self-hosted inference server or a contracted service.
- AI is off by default, per deployment and per company. Every business function works without it.
- The assistant reads, explains, prioritizes and drafts. People decide and act.

## 2. Architecture

```text
React UI ──► /api/v1/assistant/*  (requireAuth, requireTenant, requirePermission)
                    │
                    ▼
            Orchestrator ◄──────────────► AiProvider ──► model endpoint
               │      │
               │      └──► Tool gateway ──► read-only tools ──► domain services ──► PostgreSQL
               ▼
        AssistantProposal
               │  explicit human approval
               ▼
        Domain service (re-checks permission and state) ──► draft record
```

Proposed layout under `backend/src/ai/`: `providers/`, `orchestrator.js`, `tools/`, `assistants/`, `proposalService.js`, `redaction.js`. Routes go in `backend/src/routes/v1/assistant.routes.js`.

The model never receives database credentials, SQL access, file-system access or general network access. The browser never contacts the model endpoint.

### Prerequisite in the existing backend

Tools reuse domain services. Today only some logic lives in services, such as `backend/src/services/timeEntryService.js`; machine queries sit inside `backend/src/routes/v1/machines.routes.js`. `requirePermission` in `backend/src/middleware/authorize.js` is Express middleware. Add a plain `hasPermission(auth, code)` function used by both the middleware and the tool gateway, so the two cannot diverge. Where routes use the existing capabilities in `backend/src/utils/accessControl.js`, tools call the same `capabilitiesFor(auth)`.

## 3. Provider independence

`AiProvider` follows the pattern of the existing `EmailProvider` in `backend/src/email/providers/emailProvider.js`.

```js
/**
 * @typedef {object} AiProvider
 * @property {string} name
 * @property {() => {toolCalling: boolean, structuredOutput: boolean,
 *   streaming: boolean, maxContextTokens: number, hosting: 'local'|'external'}} capabilities
 * @property {() => Promise<{ok: boolean, detail?: string}>} health
 * @property {(req: GenerateRequest) => Promise<GenerateResult>} generate
 * @property {(req: GenerateRequest) => AsyncIterable<GenerateChunk>} [stream]
 * @property {(texts: string[]) => Promise<number[][]>} [embed]
 */
// GenerateRequest: { system, messages, tools, responseSchema?, maxOutputTokens, signal }
// GenerateResult:  { text, toolCalls: [{id, name, arguments}], usage, finishReason, model }
```

- Adapters translate this contract to a concrete API. Provider-specific options stay inside the adapter.
- A deterministic fake provider supports tests and development.
- Deployment configuration: `AI_ENABLED`, `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_TIMEOUT_MS`, `AI_MAX_CONCURRENCY`. These are operator-controlled. Company admins cannot enter arbitrary URLs, which avoids server-side request forgery.
- An unknown provider disables AI and logs an error. Unlike the current email factory, it does not silently substitute another provider.
- A shared contract test suite must pass for every adapter.

### Deployment options

| Option | Characteristics |
|---|---|
| Self-hosted on the application host | Data stays local; competes for resources, so it needs limits |
| Self-hosted on a separate machine | Data stays on the private network; sized independently |
| Contracted hosted service | No inference hardware; requires a data processing agreement and an approved region |

The design assumes no particular accelerator or memory size. Hardware is chosen after a candidate model has been measured against the evaluation set. The optional `ai` Compose service is described in [SELF_HOSTED_ARCHITECTURE.md](SELF_HOSTED_ARCHITECTURE.md).

## 4. Data model

All models carry a UUID `id`, `companyId`, `createdAt`, `updatedAt` and composite `(companyId, id)` foreign keys.

| Model | Main fields |
|---|---|
| `AiSettings` | One per company. `enabled`, `enabledAssistants`, `enabledProposalTypes`, `allowExternalProvider`, `allowedDataClasses`, `retentionDays`, `monthlyUsageLimit`, `language`, `updatedByUserId` |
| `AssistantConversation` | `userId`, `assistant` (`workshop`, `warehouse`, `technical`), `title`, `contextType`, `contextId`, `lastMessageAt`, `expiresAt` |
| `AssistantMessage` | `conversationId`, `role` (`user`, `assistant`), `content`, `citations`, `provider`, `model`, `promptVersion`, `inputTokens`, `outputTokens`, `status`, `feedback` |
| `AssistantToolCall` | `conversationId`, `messageId`, `toolName`, `arguments`, `outcome` (`ok`, `denied`, `invalid`, `error`, `timeout`), `resultRefs`, `resultCount`, `durationMs` |
| `AssistantProposal` | `conversationId`, `createdForUserId`, `type`, `payload`, `rationale`, `sources`, `sourceVersions`, `requiredPermission`, `status`, `expiresAt`, `decidedByUserId`, `decidedAt`, `decisionNote`, `resultType`, `resultId` |

`AssistantToolCall.resultRefs` stores record references, which is enough for traceability without copying business data. Conversations are private to their owner.

## 5. Request flow and tool gateway

1. The API authenticates the user and checks `AiSettings` and the assistant permission.
2. The orchestrator builds the prompt from a versioned template, recent messages and the tools this user may call.
3. For each tool call the gateway validates arguments with Zod, re-checks permission, injects `companyId` and `userId` from `req.auth`, applies row and time limits, and records an `AssistantToolCall`.
4. Results are reduced to allowlisted fields. Each record carries `{type, id, label, url}`.
5. The orchestrator validates the answer. Citations must refer to records returned in this conversation. Figures shown as numbers are rendered by the UI from tool results.
6. The turn ends at a fixed limit on tool rounds, tokens and elapsed time.

Tools never accept `companyId`, free-form queries or URLs. Each tool declares `name`, `description`, `inputSchema`, `permission`, `dataClass` and `handler`. A tool whose module is not available is not registered.

### Permissions

| Code | Grants |
|---|---|
| `assistant:use` | Open assistants and manage own conversations |
| `assistant:workshop`, `assistant:warehouse`, `assistant:technical` | Access to one assistant |
| `assistant:manage` | Edit `AiSettings` and view usage |

Suggested defaults: `leader` gets workshop, `lagermand` gets warehouse, and technical access is assigned explicitly. Assistant access never widens data access. Approving a proposal requires the underlying domain permission.

## 6. Capabilities

| Capability | Deterministic source | Model's contribution | Depends on |
|---|---|---|---|
| Summaries | Work orders, tasks, time entries, stock | Concise overview with links | P1-5, P1-7 |
| Prioritization | Server-side score from due date, priority, downtime and parts availability, succeeding the client heuristic in `src/utils/taskSuggestionUtils.ts` | Explains ranking and flags conflicts | P1-5 |
| Missing approvals | `TimeEntry.approvalStatus = submitted`, work orders and invoices awaiting approval | Groups by owner and age | P1-6, P1-11 |
| Uninvoiced work | `BillableItem` and `BillingAllocation`, `TimeEntry.billingStatus` | Highlights likely causes of delay | P1-15 |
| Purchasing suggestions | `StockMovement`, minimum stock, open `PurchaseOrder`s, `Supplier` lead times | Explains quantities and groups by supplier | P1-10, P3-2 |
| KPIs | KPI service with `coverage`, per [KPI_ROADMAP.md](KPI_ROADMAP.md) | Interprets trends; reports insufficient data | P2-6, P3-7 |
| Maintenance planning | `MaintenancePlan`, `Certificate`, availability | Suggests grouping and timing | P2-2, P3-3 |
| Email drafts | Recipient and facts from domain records, `EmailTemplate` | Drafts wording | P2-12 |
| Reports | Report service output | Writes the narrative around fixed tables | P2-6 |

| Assistant | Focus |
|---|---|
| Workshop manager | Daily summary, prioritization, missing time approvals, uninvoiced work, customer email drafts |
| Warehouse manager | Stock levels, purchasing suggestions, late deliveries, supplier email drafts, consumed but unbilled parts |
| Technical manager | KPIs, maintenance planning, expiring certificates, management reports, revenue leakage |

## 7. Proposals and hard limits

### Allowed proposal types

Approval creates a draft or a low-risk change. The list is a fixed allowlist in code.

| Type | Result of approval | Required permission |
|---|---|---|
| `email_draft` | `EmailOutbox` row in `draft`; sending always needs the separate email approval | `email:send` |
| `purchase_order_draft` | `PurchaseOrder` in `draft` | Purchasing write permission (P3-2) |
| `invoice_draft` | `Invoice` in `draft` | `billing:run` |
| `work_order_create` | New `WorkOrder` in its initial status | Work order write permission (P1-5) |
| `task_assignment` | Assignment change | Task assignment permission (P1-5) |
| `maintenance_reschedule` | Changed due date on a `MaintenancePlan` | Maintenance write permission (P2-2) |
| `report_save` | Saved report | Report permission (P2-6) |
| `automation_rule_change` | Changed settings on an `AutomationRule`, within that rule's allowlist | `automation:manage` |

### Never available to the assistant

The following have no tool and no proposal type. The assistant may link the user to the normal screen.

- Approving time entries, payroll periods or payroll exports.
- Approving, finalizing, sending or crediting invoices, and running billing.
- Approving or placing purchase orders, and adjusting stock.
- Changing rates, prices, users, roles, permissions, `AiSettings` or public QR exposure.
- Deleting records, or closing safety and compliance items.

### Lifecycle

`pending → approved → executed`, with `rejected`, `expired`, `stale` and `failed` as other end states.

- Approval is an explicit request from a signed-in person. Text in a conversation is never approval.
- The approval screen shows the exact payload, the sources and any difference from current values.
- Execution locks the proposal, re-checks the approver's permission, compares `sourceVersions` and runs the domain service with an `IdempotencyKey`. Changed sources make the proposal `stale`.
- The state change, the domain write and `auditLogService.recordAuditLog` share one transaction.

## 8. API

All routes are under `/api/v1` and return `{success, data}`.

| Route | Purpose |
|---|---|
| `GET /assistant/capabilities` | Assistants and tools available to the caller |
| `GET`, `POST /assistant/conversations` | List and start conversations |
| `GET`, `DELETE /assistant/conversations/:id` | Read or delete an own conversation |
| `POST /assistant/conversations/:id/messages` | Send a message; optionally streamed |
| `GET /assistant/proposals` | Pending proposals visible to the caller |
| `POST /assistant/proposals/:id/approve`, `/reject` | Decide on a proposal |
| `GET`, `PUT /assistant/settings` | Company settings |

## 9. Scheduled use

Scheduled assistant summaries run as `Job`s on `backend/src/jobs/worker.js`, created by their own `JobSchedule`. The automation engine stays deterministic and does not call a model. A background job acts for one named recipient and rebuilds that user's `auth` context at run time; if the user is disabled or has lost access, the job stops. A job may prepare a summary or a proposal and can never approve one. If the model is unavailable, the deterministic digest is delivered without narrative.

## 10. Security and privacy

- **Tenant isolation:** every query, cache key and any future search index includes `companyId`. Caches also include a hash of the caller's permissions.
- **Prompt injection:** record text, documents and emails are passed as delimited, untrusted data. Safety rests on the gateway and the approval step, since filtering alone is unreliable. Model output is rendered as sanitized text, and external links and images are not loaded automatically.
- **Data classes:** `operational`, `commercial`, `personal`. Pay and cost rates, bank details, credentials and tokens are excluded from all tools. Personal names are replaced by role labels where the task allows. An external provider receives only classes allowed in `AiSettings`.
- **Retention:** a purge job deletes conversations after `retentionDays`. Decided proposals and audit entries follow the audit retention policy. Company export and offboarding include these tables.
- **Audit:** settings changes and proposal decisions use existing `AuditAction` values (`update`, `approve`, `reject`, `create`) with the proposal ID in `details`.
- **Retrieval:** structured tools come first. If document search is added later, embeddings live in PostgreSQL, are filtered by company and document permission before ranking, and respect `DocumentLink.accessLevel`.

## 11. Operations and quality

- Per-user rate limits, per-company usage limits and a global concurrency cap. Timeouts and a circuit breaker protect the API.
- When AI is disabled or down, the UI hides or disables the assistant and the rest of the application is unaffected.
- Metrics: latency, error rate, usage, denied tool calls, citation failures, proposal acceptance rate.
- An evaluation set of synthetic fixtures in the languages users need covers each capability, missing data and injection attempts. It runs before any change of model, prompt or tool.
- Release tests: cross-company access through every tool, cache and conversation; permission parity with the UI; no path from model output to a forbidden action; duplicate approval executes once.

Rollout follows section 4 of [AI_ASSISTANTS_ROADMAP.md](AI_ASSISTANTS_ROADMAP.md).

## 12. Open owner decisions

1. Self-hosted or contracted model serving, and the acceptable hosting region.
2. Budget for inference and the expected number of concurrent users.
3. Which data classes may be sent to a model, and whether employee-level figures are allowed.
4. Retention period for conversations.
5. Who holds technical manager access, and which proposal types to enable first.
6. Required languages.

## 13. Implementation tasks

See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).

- P3-5 AI platform
- P3-6 Assistants
- P1-2 Roles and permissions
- P1-3 Tenant foreign keys
- P1-5 Customers and work orders
- P1-6 Status split
- P1-7 Time API
- P1-10 Inventory
- P1-11 Invoicing core
- P1-13 Audit
- P1-15 Uninvoiced overview
- P1-18 Job worker
- P2-2 Maintenance
- P2-6 KPI
- P2-7 Export
- P2-8 Security review
- P2-10 Automation engine core
- P2-12 Email service
- P3-2 Purchasing
- P3-3 Compliance
- P3-7 Analytics
