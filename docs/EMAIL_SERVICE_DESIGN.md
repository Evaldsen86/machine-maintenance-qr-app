# Email Service Design

**Status: Design only, except rollout step 1.** P1-14 is implemented: the worker dispatches through per-company `email.process_outbox` jobs, claims use `FOR UPDATE SKIP LOCKED` with `lockedBy`/`lockedUntil`, exhausted rows are excluded in SQL, enqueue accepts a transaction, and `source`, `transport`, `isSimulated` and `cancelReason` exist. Exhausted rows stay `failed` with `attemptCount >= maxAttempts`; the `dead` status and per-company uniqueness are deferred. The `time_entry_submitted` hook still enqueues after commit.

Related: [Existing email notifications](EMAIL_NOTIFICATIONS.md), [Automation engine](AUTOMATION_ENGINE_DESIGN.md), [Self-hosted architecture](SELF_HOSTED_ARCHITECTURE.md), [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md), [Rental management](RENTAL_MANAGEMENT_DESIGN.md), [Recurring billing](RECURRING_BILLING_DESIGN.md), [AI integration](AI_INTEGRATION_ARCHITECTURE.md).

## 1. Scope

The service extends the existing outbox into one outbound email layer for internal notifications and for messages to customers and suppliers. It is **outbound only**. It does not read mailboxes, detect replies or track opens and clicks.

## 2. Existing foundation

| Existing piece | What it does | Gap to close |
|---|---|---|
| `EmailOutbox` (`database/prisma/schema.prisma`) | One row per recipient with `entityType`, `entityId`, `scheduledAt`, attempts and a globally unique `idempotencyKey` | No sender, template version, approval or lease |
| `CompanyNotificationSetting`, `backend/src/services/notificationSettingsService.js` | Per-type enabled flag and recipients; admin only | Move to `requirePermission`; audit in the same transaction |
| `backend/src/email/recipientResolver.js` | Resolves active users, roles and external addresses within one company | Add entity contacts |
| `backend/src/email/emailOutboxService.js` | Enqueue, claim, mark sent or failed, cancel; 1, 5, 30 minute backoff | Exhausted rows can fill the candidate window; `processing` rows are never recovered; writes and audit are separate |
| `backend/src/email/emailDispatcher.js` | Sends claimed rows | Ignores `previewOnly`, so console output is recorded as `sent` |
| `backend/src/email/providers/` | Console and SMTP providers | Single global `EMAIL_FROM`; `EMAIL_REPLY_TO` is read in `backend/src/config/env.js` but never passed on |
| `backend/src/email/templates/` | Danish layout with HTML escaping and one template | Dates use the server time zone |
| `backend/src/routes/v1/emailOutbox.routes.js` | Latest 50 rows for admins | No filters, paging or actions |
| `backend/src/jobs/processEmailOutbox.js` | One-shot CLI | Needs the worker |

P1-14 fixes starvation, stuck rows and transactional enqueue before this work starts.

## 3. Data model

New models have a UUID `id`, `companyId`, `createdAt`, `updatedAt` and composite `(companyId, id)` foreign keys. Instants are UTC.

### CompanyEmailSender

`purpose` (`default`, `service`, `billing`, `purchasing`, `rental`), `displayName`, `fromAddress`, `replyToAddress`, `signature`, `verificationStatus` (`unverified`, `verified`, `failed`), `verifiedAt`, `transportRef` (name of a server-side transport profile), `isActive`. One active sender per purpose, falling back to `default`.

- Until a domain is verified, mail goes from the platform `EMAIL_FROM` with the company display name and the company's `Reply-To`.
- A custom `fromAddress` requires SPF, DKIM and DMARC alignment confirmed by the operator.
- SMTP credentials stay in backend environment variables or a secret store. The database holds only `transportRef`.
- `SendEmailInput` gains `from`, `replyTo` and a stable `messageId`.

### EmailTemplate

`key` (matches a notification or rule type), `locale` (default `da`), `version`, `subject`, `body` (plain text with placeholders), `status` (`draft`, `published`, `archived`), `requiresApproval`, `senderPurpose`, `createdByUserId`, `publishedByUserId`. Unique `(companyId, key, locale, version)`; one published version per key and locale.

- Built-in templates remain in `backend/src/email/templates/`. A published company template overrides one.
- A code registry per key lists allowed placeholders, required placeholders, audience (internal or external) and sample data.
- Substitution only: no expressions or user-supplied HTML. Output is escaped and wrapped by `renderLayout`. Line breaks are stripped from subjects.
- Published versions are immutable. Dates and amounts are formatted for the locale and `Company.timezone`.
- External templates get a footer that fits a reply address, replacing the current "do not reply" default.

### EmailOutbox extensions

| Field | Purpose |
|---|---|
| `senderId`, `fromSnapshot`, `replyToSnapshot` | Sender used for this message |
| `templateId`, `templateVersion` | Template used; rendered content stays in the existing body columns |
| `followUpId` | Link to `EmailFollowUp` |
| `source` | `system`, `automation`, `manual` |
| `audience` | `internal` or `external` |
| `createdByUserId`, `approvedByUserId`, `approvedAt`, `rejectionReason` | Approval trail |
| `sendAfter`, `expiresAt` | Requested send time, kept apart from retry time in `scheduledAt` |
| `lockedUntil`, `lockedBy` | Lease for recovery |
| `transport`, `isSimulated` | Which provider handled it and whether it was only simulated |
| `cancelReason`, `resendOfId` | Cancellation and manual resend |

`EmailOutboxStatus` gains `draft`, `pending_approval`, `rejected` and `dead`. `failed` then means a retry is scheduled and `dead` means no automatic retry remains. Existing exhausted rows migrate to `dead`. Uniqueness becomes `(companyId, idempotencyKey)`.

```
draft -> pending_approval -> pending -> processing -> sent
                 \-> rejected              \-> failed -> processing
                                                \-> dead
draft, pending_approval, pending, failed -> cancelled
```

### EmailFollowUp

`entityType`, `entityId`, `kind`, `templateKey`, `recipientConfig`, `steps` (offsets in days), `nextStep`, `nextRunAt`, `anchorAt`, `status` (`active`, `paused`, `completed`, `stopped`), `stopReason`, `stoppedAt`, `stoppedByUserId`, `responsibleUserId`, `requiresApproval`. At most one active or paused follow-up per `(companyId, entityType, entityId, kind)`.

## 4. Behaviour

### Recipients

`resolveRecipients` is extended with entity relations: the `Customer` or `Supplier` contact, the responsible user and assignees. Each recipient gets a separate row, so addresses are never exposed to one another. Recipients are revalidated just before sending. Inactive users and customers are skipped. A per-customer or per-supplier opt-out blocks non-essential follow-ups. Free-typed addresses are allowed only for manual messages and require approval.

### Preview

`POST /email/preview` renders subject, text and HTML from sample data or a real entity the caller may read. Nothing is stored. The UI shows HTML in a sandboxed iframe. Users can send a test to their own address.

### Approval

- External messages require `email:approve` by default. Internal notifications do not.
- The approver sees the exact rendered content and recipients and may edit before approving. Any later edit returns the message to `pending_approval`.
- Turning approval off for a template requires `email:manage` and is audited.
- Drafts proposed through `AssistantProposal` always require approval.
- Unapproved messages expire at `expiresAt`.

### Scheduling

Users pick a local date and time, stored as UTC in `sendAfter`. Companies can set a sending window for external mail; messages outside it move to the next window. The worker `backend/src/jobs/worker.js` dispatches due rows through a per-company `email.process_outbox` job. `EMAIL_PROCESS_ON_ENQUEUE` remains only as a development convenience.

### Links to business entities

The existing `entityType` and `entityId` columns are the link, with a new index `(companyId, entityType, entityId)`. Allowed types include `time_entry`, `work_order`, `offer`, `invoice`, `customer`, `supplier`, `purchase_order`, `rental_agreement` and `maintenance_plan`. Because the link is polymorphic, the service verifies that the entity belongs to the same company. Each entity page can show its email history. Internal links point to authenticated app routes; external emails never contain internal routes. Attachments such as a quote PDF reference a `StoredFile` through `DocumentLink`.

### Deduplication

- The key is `type:entityId:occurrence:step:recipient`, following the pattern in `backend/src/email/notificationService.js`.
- Enqueue uses `ON CONFLICT DO NOTHING` inside the caller's transaction, since a caught unique violation would abort it.
- Manual sends require an `Idempotency-Key` header, stored in `IdempotencyKey`.
- A cooldown per entity and recipient limits repeated follow-ups.
- A deliberate resend creates a new row with `resendOfId`.

### Retries and uncertain outcomes

- Keep the existing backoff and `EMAIL_MAX_ATTEMPTS`. Permanent SMTP 5xx rejections go straight to `dead`.
- Claim with `FOR UPDATE SKIP LOCKED` and a lease.
- SMTP cannot guarantee exactly-once delivery. If a lease expires mid-send, internal mail is retried with the same `Message-ID`; external mail moves to `dead` marked as outcome unknown for a person to decide.
- Users with `email:send` can retry `dead` rows after the entity is rechecked.

### History

The history view filters by status, type, recipient, entity and date, with paging. It shows attempts, last error, approver and timestamps. `sent` means the mail server accepted the message; it does not prove inbox delivery. Simulated messages are labelled as such. Viewing a body requires `email:read` and read access to the linked entity.

## 5. Follow-ups

Follow-ups are created by an `AutomationRule` or manually.

| Kind | Continues while | Stops when |
|---|---|---|
| Customer quote | `Offer.status = sent` | Accepted, rejected, expired, revised or deleted |
| Supplier quote or PO | Quote request open or `PurchaseOrder` is `ordered` | Response recorded, order received or `canceled` |
| Delivery delay | `expectedOn` passed and order open | `received`, `canceled` or `expectedOn` moved forward |
| Internal reminder | Condition still true | Condition cleared or entity cancelled |

- A resolving `DomainEvent` stops the follow-up and cancels its unsent rows in one transaction.
- The condition is checked again before each step is created and immediately before dispatch, so a delayed event cannot cause a stale send.
- Staff can pause, resume or stop a follow-up, and record "response received".
- After the last step the follow-up completes and the responsible user is notified.
- A message already handed to the mail server cannot be recalled.

**Replies.** Replies go to the `Reply-To` mailbox and are handled by staff. The system learns of a reply only when someone updates the entity or stops the follow-up. The UI must say this wherever follow-ups are configured. Automatic reply detection would need a separate inbound integration and is out of scope.

## 6. Development and test transport

- Development and test default to the existing console provider. `setEmailProviderForTests` continues to inject mocks.
- Add an in-memory mock provider for assertions and optional support for a local catcher such as Mailpit.
- Outside production, real SMTP is refused unless `EMAIL_ALLOW_EXTERNAL=true` and the recipient is on `EMAIL_ALLOWED_RECIPIENTS`.
- In production, an unknown provider or disabled email must not silently mark mail as sent. Startup fails on an unknown provider.
- Restored stacks start with email disabled. Before enabling it in a non-production copy, cancel restored pending rows.

## 7. API and permissions

Routes are under `/api/v1`, return `{ success, data }` and use `requirePermission` from `backend/src/middleware/authorize.js`.

| Route | Permission |
|---|---|
| `GET /email-outbox`, `GET /email-outbox/:id`, `GET /email/follow-ups` | `email:read` |
| `POST /email/preview`, `POST /email/messages`, `POST /email-outbox/:id/retry`, `POST /email-outbox/:id/cancel` | `email:send` |
| `POST /email/follow-ups`, `POST /email/follow-ups/:id/stop` | `email:send` |
| `POST /email-outbox/:id/approve`, `POST /email-outbox/:id/reject` | `email:approve` |
| `/email/senders`, `/email/templates`, `/notification-settings` writes | `email:manage` |

Every state change calls `recordAuditLog({ tx, ... })` in the same transaction, using existing `AuditAction` values. Audit details omit message bodies. Per-company rate limits cap outbound volume.

## 8. Rollout

1. P1-14 reliability fixes and dispatch from the worker.
2. Senders, templates, preview and history.
3. Approval, scheduling and manual messages.
4. Follow-ups, starting with customer quotes.

`CompanyNotificationSetting` keeps serving simple system notifications. Types taken over by automation move to `AutomationRule`, and only one path is active per type.

Tests cover tenant isolation, escaping, approval invalidation, concurrent claims, lease expiry, stopping follow-ups between enqueue and dispatch, and the guard against real sending in development.

## 9. Open owner decisions

- Shared platform sending domain or each company's own domain.
- Who approves external mail, and whether authors may approve their own.
- Which external message types may ever be sent without approval.
- Default follow-up cadence and sending window.
- Retention period for bodies and recipient addresses.

## 10. Implementation tasks

- P2-12 Email service
- Dependencies: P1-2, P1-3, P1-13, P1-14, P1-18
- Related: P2-1, P2-3, P2-8, P2-10, P2-11, P3-2
