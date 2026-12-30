# Email notifications — Maskiina

**Status:** Pilot implemented (`time_entry_submitted` only)  
**Stack:** Phase 6A Express + Prisma + PostgreSQL (`backend/src/`)

This document describes the reusable email foundation and how to operate the pilot.

---

## Architecture

```
Time entry submit (committed)
        │
        ▼
Company notification setting enabled?
        │ yes
        ▼
Resolve recipients (users / roles / external) — tenant scoped
        │
        ▼
Insert email_outbox rows (unique idempotency_key)
        │
        ▼
Async dispatcher → EmailProvider (console | smtp)
        │
        ├─ success → status=sent + audit
        └─ failure → status=failed, retry with backoff + audit
```

Important rules:

1. **Business first** — submitting time never depends on SMTP success.
2. **Tenant isolation** — every setting, recipient, and outbox row is scoped by `company_id`.
3. **No secrets in the UI** — SMTP/API keys live only in backend environment variables.
4. **Generic settings** — one row per `(companyId, notificationType)` with JSON recipient config. Adding a new type does **not** require new boolean columns.

### Core modules

| Path | Role |
|------|------|
| `backend/src/email/providers/` | `EmailProvider` interface, Console, SMTP |
| `backend/src/email/emailOutboxService.js` | Enqueue, claim, mark sent/failed |
| `backend/src/email/emailDispatcher.js` | Process outbox + retries |
| `backend/src/email/recipientResolver.js` | Tenant-safe recipient expansion |
| `backend/src/email/notificationService.js` | Domain hooks (pilot: time entry submit) |
| `backend/src/email/templates/` | Danish layout + type templates |
| `backend/src/services/notificationSettingsService.js` | CRUD for company settings |

### Database

- `company_notification_settings` — `notificationType` (string), `enabled`, `recipientConfig` JSON, optional `reminderConfig` JSON
- `email_outbox` — delivery queue/log with status, attempts, idempotency key

Recipient JSON shape:

```json
{
  "userIds": ["uuid-…"],
  "roleCodes": ["leader", "admin"],
  "externalEmails": ["finance@example.com"]
}
```

---

## Environment variables

Configure in `backend/.env` (never `VITE_*`):

| Variable | Purpose | Typical dev |
|----------|---------|-------------|
| `EMAIL_ENABLED` | Master switch; `false` forces console provider | `false` |
| `EMAIL_PROVIDER` | `console` or `smtp` | `console` |
| `EMAIL_FROM` | From header | `Maskiina <noreply@…>` |
| `EMAIL_REPLY_TO` | Optional | empty |
| `EMAIL_MAX_ATTEMPTS` | Max provider send attempts per outbox row (1–20) | `3` |
| `EMAIL_PROCESSING_STALE_MS` | Reclaim stuck `processing` after this many ms (min 30000) | `300000` (5 min) |
| `EMAIL_PROCESS_ON_ENQUEUE` | Process immediately after enqueue | `true` |
| `EMAIL_JOB_SECRET` | Secret for internal process endpoint | random |
| `APP_PUBLIC_URL` | Base URL for links in emails | `http://localhost:5173` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS` | SMTP only when provider=`smtp` and enabled | empty in dev |

Frontend:

| Variable | Purpose |
|----------|---------|
| `VITE_API_URL` | e.g. `http://localhost:3000/api/v1` — required for Settings UI |

---

## Console development mode

```env
EMAIL_ENABLED=false
EMAIL_PROVIDER=console
```

or

```env
EMAIL_ENABLED=true
EMAIL_PROVIDER=console
```

Both use `ConsoleEmailProvider`, which logs a preview to the backend console and marks the outbox row as `sent`. No network call is made.

---

## SMTP configuration

```env
EMAIL_ENABLED=true
EMAIL_PROVIDER=smtp
EMAIL_FROM="Maskiina <noreply@your-domain.gl>"
SMTP_HOST=smtp.office365.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=noreply@your-domain.gl
SMTP_PASS=…app-password-or-secret…
```

Works with Microsoft 365, Google Workspace, or any standard SMTP relay. Ensure SPF/DKIM/DMARC are configured by IT for production deliverability.

---

## Notification types

| Type key | Trigger | Pilot |
|----------|---------|-------|
| `time_entry_submitted` | Technician submits a time entry for approval | **Yes** |

To add a future type (no schema migration for columns):

1. Add key to `backend/src/email/notificationTypes.js`
2. Add a Danish template under `backend/src/email/templates/`
3. Call enqueue from the domain service **after** the business transaction commits
4. Optionally add a Settings UI card
5. Add tests

---

## Recipient configuration

Company admins configure recipients in **Indstillinger → Notifikationer**:

- Selected company users
- Selected roles (all active users with that role in the company)
- Optional external email addresses

API:

- `GET /api/v1/notification-settings` (admin)
- `GET /api/v1/notification-settings/:type` (admin)
- `PUT /api/v1/notification-settings/:type` (admin)
- `GET /api/v1/email-outbox` (admin, recent deliveries)

Cross-company user IDs are rejected on save. Role/user resolution always filters by `companyId`.

---

## Retry behaviour

1. Outbox row starts as `pending`
2. Dispatcher **atomically claims** rows (`SELECT … FOR UPDATE SKIP LOCKED`) → `processing`, increments `attemptCount`, refreshes `updated_at`
3. Provider send runs only when `attemptCount <= maxAttempts` (because the increment happens *before* send)
4. On success → `sent` (+ `provider_message_id` when available)
5. On failure → `failed`, stores `lastError`, schedules next try (`1m`, `5m`, `30m` backoff)
6. After `maxAttempts` successful claims that have already attempted send, further failed rows are not reclaimable
7. Rows left in `processing` (worker crash) are **reclaimed** after `EMAIL_PROCESSING_STALE_MS` (default 5 minutes, minimum 30 seconds). Reclaim increments `attemptCount` again. If that exceeds `maxAttempts`, the row is marked `failed` **without** another provider call

### Attempt-count examples (`maxAttempts = 3`)

| After claim `attemptCount` | Action |
|----------------------------|--------|
| 1, 2, or 3 | Call provider (`send`) |
| 4+ (stale reclaim past budget) | `failed`, no provider call |

The comparison after claim is `attemptCount > maxAttempts` ⇔ skip send. Using `>=` would incorrectly skip the final allowed send.

### Concurrent workers

Claiming uses a PostgreSQL transaction with `FOR UPDATE SKIP LOCKED`, so two workers cannot claim the same outbox row. Conditional updates alone (select then update) are **not** used as the primary concurrency control.

### Delivery semantics (at-least-once)

SMTP (and most providers) provide **at-least-once** delivery from the application’s point of view, not exactly-once.

If the provider accepts the message and the process crashes **before** `markSent`, stale recovery may call the provider again. The outbox `idempotency_key` prevents duplicate *rows*, not duplicate *SMTP submissions*.

Correlation headers are attached for ops / provider logs (not a dedupe guarantee):

- `X-Maskiina-Outbox-Id` — stable outbox UUID
- `X-Maskiina-Idempotency-Key` — enqueue key
- `X-Maskiina-Notification-Type`
- `X-Maskiina-Entity-Ref` when entity ids exist

Manual / cron processing:

```bash
cd backend
node src/jobs/processEmailOutbox.js
```

Or:

```http
POST /api/v1/internal/jobs/process-email-outbox
Header: x-email-job-secret: <EMAIL_JOB_SECRET>
```

---

## Security / tenant isolation

- JWT `companyId` scopes all settings and outbox queries
- Recipient users must belong to the same company
- External emails are company-specific configuration, not shared
- Email bodies avoid passwords, tokens, and unnecessary PII
- Audit log entries for enqueue (`create` on `email_outbox`), send (`export`), fail (`status_change`), and settings updates (`update` on `company_notification_setting`)

---

## Local verification checklist

1. Apply migration: `npm run prisma:migrate:deploy` (from `backend/`)
2. `npm run seed:v1`
3. Set `EMAIL_PROVIDER=console`, start `npm run dev:v1`
4. Log in as admin in the frontend with `VITE_API_URL` pointing at the API
5. Enable **Tidsregistrering til godkendelse** and choose recipients
6. Submit a time entry via API as technician
7. Confirm console preview + `email_outbox` row `sent`
