# Self-Hosted Architecture

**Status: Design only. Nothing in this document is implemented unless marked as existing.**

Related: [Architecture decision](ARCHITECTURE_DECISION.md) · [Self-hosting README](README_SELF_HOSTING.md) · [Backup and restore](BACKUP_AND_RESTORE.md) · [Deployment checklist](DEPLOYMENT_CHECKLIST.md) · [Legacy backend status](LEGACY_BACKEND_STATUS.md) · [Public QR access](PUBLIC_QR_ACCESS_DESIGN.md) · [Supabase removal](SUPABASE_REMOVAL_PLAN.md) · [Automation engine](AUTOMATION_ENGINE_DESIGN.md) · [Email service](EMAIL_SERVICE_DESIGN.md) · [AI integration](AI_INTEGRATION_ARCHITECTURE.md) · [Financial traceability](FINANCIAL_TRACEABILITY_DESIGN.md)

## 1. Purpose and constraints

This document turns the direction in [ARCHITECTURE_DECISION.md](ARCHITECTURE_DECISION.md) into a concrete deployment design for Maskiina.gl. Where the two differ (for example `/api/v1` paths, Prisma as the chosen ORM, and the job worker), this document applies.

- **No Supabase and no MongoDB.** PostgreSQL is the only database, including for the job queue. Removal is planned in [SUPABASE_REMOVAL_PLAN.md](SUPABASE_REMOVAL_PLAN.md).
- **Hardware is undecided.** The stack must run on any host that supports Docker Engine and Docker Compose v2: a physical server, a virtual machine or a rented host. Nothing depends on a vendor, a GPU, a fixed host path or a specific CPU architecture. Images should be built for both `linux/amd64` and `linux/arm64`.
- **AI is optional.** The application starts and works fully with AI disabled. An AI server is reached only through a configured endpoint.
- **Configuration over rebuilds.** One built image set should run in every environment, with differences supplied by environment variables and mounted files.

## 2. Current state

The findings below come from reading the repository. The Docker setup has not been verified by running it.

| Area | Existing | Gap |
|---|---|---|
| Frontend | React 18, TypeScript and Vite in `src/`; `src/lib/apiClient.ts` | Most screens still use browser storage. `VITE_API_URL` is fixed at build time |
| Backend | Express app in `backend/src/`, mounted at `/api/v1`, with security headers, configurable `TRUST_PROXY` and rate limiting | No graceful shutdown or readiness check |
| Database | `database/prisma/schema.prisma` and migrations | The initial migration has a UTF-8 BOM that blocks `prisma migrate deploy` on an empty database |
| Startup | Existing: `npm start` and `npm run dev` in `backend/` run `src/server.js`; legacy Mongo uses `start:legacy` and `dev:legacy` | Legacy Mongo code remains alongside v1; see [LEGACY_BACKEND_STATUS.md](LEGACY_BACKEND_STATUS.md) |
| Backend image | Existing: `backend/Dockerfile` builds from the repository root, generates the Prisma client and runs `src/server.js` | Not verified with Docker; runs as root and keeps dev dependencies |
| Compose | `docker-compose.yml`, described in its own header as a skeleton | Publishes 5432, 9000, 9001 and the backend port; hard dependency on MinIO; no healthchecks beyond PostgreSQL; no migration, worker or backup service; fixed `container_name` values |
| Frontend image | Root `Dockerfile` builds `dist/` into a separate Nginx image | Default Nginx has no SPA fallback; no `.dockerignore`; `VITE_API_URL` is passed at runtime in Compose, where Vite ignores it |
| Reverse proxy | `docker/nginx.conf` | The stock `nginx` service has no built assets, so it serves the default page. `proxy_pass http://backend:3000/` strips `/api`. Port 443 is published but there is no TLS listener. No security headers or rate limits |
| Configuration | `.env.example`, `backend/.env.example`, `backend/src/config/env.js` | Compose passes `APP_PUBLIC_URL`, `TRUST_PROXY` and the main email settings, but not `EMAIL_REPLY_TO`, `EMAIL_MAX_ATTEMPTS` or `EMAIL_PROCESS_ON_ENQUEUE`. `REFRESH_TOKEN_EXPIRES_IN`, `STORAGE_TYPE`, `UPLOAD_DIR` and `MINIO_*` are not read by `env.js`. `.env.example` suggests root MinIO keys for the app |
| Files | `MachineDocument` table; `maskiina_uploads` volume; public QR images stored in PostgreSQL | No general storage service or document upload endpoint |
| Jobs | `backend/src/jobs/processEmailOutbox.js` (CLI) and `POST /api/v1/internal/jobs/process-email-outbox` | No scheduler or general queue |
| Email | `backend/src/email/`, `EmailOutbox`, console and SMTP providers | Outbox reliability defects; an unknown `EMAIL_PROVIDER` silently falls back to console |
| Backups | Guidance in [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) | No scripts, schedule, encryption, off-site copy or restore test |
| CI | `.github/workflows/deploy.yml` | Deploys to Vercel and calls Supabase; runs no tests |
| Docs | [README_SELF_HOSTING.md](README_SELF_HOSTING.md), [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md), `database/README.md` | Still describe Dockerfiles, Nginx config and Prisma tooling as missing |

## 3. Target topology

```text
 Browser / phone
      │ HTTPS :443 (HTTP :80 redirects)
      ▼
 ┌──────────────────────────── edge network ────────────────────────────┐
 │  nginx: TLS, static SPA from the image, /api/v1/ reverse proxy        │
 │      │                                                                │
 │      ▼                                                                │
 │  backend (Express, :3000)                                             │
 └──────┼────────────────────────────────────────────────────────────────┘
        │ internal network (no published ports)
        ├──────────────► postgres ◄────────────── worker (backend/src/jobs/worker.js)
        ├──────────────► file storage ◄──────────┤
        │                (volume or S3-compatible)│
        │                migrate (one-shot) ──► postgres
        │                backup ──► postgres, file storage ──► off-site target
        │
        └─ controlled egress ──► SMTP relay, accounting API, optional AI server
```

| Service | Image | Role | Required |
|---|---|---|---|
| `nginx` | Built by the root `Dockerfile`, containing `dist/` and the Nginx config | Only public entry point | Yes |
| `backend` | Backend image running `backend/src/server.js` | REST API | Yes |
| `worker` | Same backend image, command `node src/jobs/worker.js` | Background jobs and schedules | Yes |
| `migrate` | Same backend image | Runs `prisma migrate deploy` once before `backend` and `worker` start | Yes |
| `postgres` | Pinned PostgreSQL 16 image | System of record and job queue | Yes |
| `backup` | Small image with matching `pg_dump` and a backup tool | Scheduled encrypted backups | Yes |
| `object-store` | Any maintained S3-compatible server | Alternative to the local volume, behind a Compose profile | No |
| `ai` | Operator-chosen inference server | Local model serving, behind a Compose profile | No |

Merging the `frontend` and `nginx` services removes the mismatch in the current skeleton. Drop fixed container names so that more than one stack can run on a host.

## 4. Components

### 4.1 Frontend

- Serve the SPA and the API from the same origin. Build production images with `VITE_API_URL=/api/v1`; `getApiBaseUrl()` in `src/lib/apiClient.ts` already accepts a relative path.
- If more per-deployment frontend settings are needed, load them from a runtime `/config.json` generated at container start. Secrets never go into frontend configuration.
- Self-host fonts and bundle CDN assets such as the Leaflet icons in `src/components/MachineMap.tsx`. Map tiles and geocoding remain optional external calls and should be configurable.
- `public/sw.js` caches responses cache-first. It already bypasses `/api/`, `/q/` and authenticated requests, and should be revalidated or removed before production.

### 4.2 Backend

- Keep the layout of `backend/src/`: routes, Zod validators, services. Move Prisma access out of route handlers (for example `backend/src/routes/v1/machines.routes.js`) into domain services so that the API, worker and AI tools share one implementation.
- All endpoints live under `/api/v1` and return `{success, data}`. Authorization uses `requirePermission` from `backend/src/middleware/authorize.js` with `resource:action` codes.
- Writes call `auditLogService.recordAuditLog` inside the same transaction.
- Set the existing `TRUST_PROXY` to 1 behind Nginx and handle `SIGTERM` by draining requests and disconnecting Prisma.
- Add `/api/v1/ready`, which checks the database and migration state. The existing `/api/v1/health` stays a liveness check.
- Validate all configuration in `backend/src/config/env.js` at startup. Extend the existing production checks in `backend/src/config/security.js` to reject unknown provider names.
- Images run as a non-root user on a supported Node LTS release, with multi-architecture builds and a `.dockerignore` that excludes `.env` and `node_modules`.

### 4.3 PostgreSQL and Prisma

- `database/prisma/` remains the only schema and migration source. The backend build context must include it, for example by building from the repository root.
- Generate the Prisma client inside the image build for the target platform. Keep the Prisma CLI available to the `migrate` service.
- Use separate database roles: an owner role for migrations and a least-privilege role for `backend` and `worker`.
- Migrations are additive first. Take a backup before each release that migrates. Rollback of a destructive migration means restoring that backup.
- In production the existing `backend/src/scripts/seed.js` creates only the first company and admin from operator-supplied credentials. A dedicated bootstrap command can replace it later.
- PostgreSQL may also be an external server. Only `DATABASE_URL` changes in that case.

### 4.4 Nginx and HTTPS

- Redirect port 80 to 443. Use `proxy_pass http://backend:3000;` without a trailing slash so `/api/v1/` is preserved.
- SPA fallback with `try_files $uri /index.html`. Long cache lifetime for hashed assets, `no-cache` for `index.html`.
- Headers: HSTS, `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, frame restrictions.
- Add proxy-level rate limits on `/api/v1/auth/` and `/api/v1/public/`. Redact public QR tokens from Nginx access logs, as the backend already does; see [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md).
- Block `/api/v1/internal/` at the proxy.
- Keep a small default body limit and allow a larger one only on upload routes.
- Certificates are mounted read-only from a configurable host directory. Supported sources are ACME (Let's Encrypt) for public domains and a company CA for internal domains. If an upstream proxy terminates TLS, Nginx can run in a plain-HTTP mode behind it and trust that proxy's forwarded headers.
- Camera-based QR scanning in mobile browsers requires HTTPS, so TLS is mandatory even on internal networks.

### 4.5 File storage

A storage service in `backend/src/storage/` exposes one interface (`put`, `get`, `delete`, `exists`) with two adapters:

| `STORAGE_TYPE` | Use | Notes |
|---|---|---|
| `local` (default) | Single host | Named volume mounted at `UPLOAD_DIR` in `backend` and `worker` |
| `s3` | Separate storage server or several hosts | Generic `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`. Replaces the MinIO-specific variables |

- Object keys are generated by the server as `<companyId>/<fileId>`. User file names are metadata only.
- Every download goes through the backend, which checks company and permission. Nginx may offload delivery through an `internal` location (`X-Accel-Redirect`) after that check.
- Uploads enforce size limits, an allowlist of detected MIME types and a SHA-256 checksum. Files stay in `pending` until a scan job marks them `available`.
- Deletion is soft. A purge job removes bytes after a retention period longer than the backup interval.
- The existing `MachinePublicImage` keeps its sanitized bytes in PostgreSQL. A `DocumentLink` never makes a file public by itself; public exposure stays in the flow described in [PUBLIC_QR_ACCESS_DESIGN.md](PUBLIC_QR_ACCESS_DESIGN.md).

### 4.6 Email

Reuse the existing provider interface in `backend/src/email/providers/emailProvider.js` and the SMTP settings in `backend/.env.example` (`EMAIL_ENABLED`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`). Pass them to both `backend` and `worker`. The worker drives outbox delivery. Sender identities, templates and approvals are defined in [EMAIL_SERVICE_DESIGN.md](EMAIL_SERVICE_DESIGN.md).

### 4.7 Optional AI server

The backend and worker call an AI endpoint configured by `AI_ENABLED` (default `false`), `AI_PROVIDER`, `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY`. The endpoint may be a container on the same host, another machine on the private network or a contracted service. The core stack reserves no GPU or memory for it, and an unavailable AI server only disables assistant features. See [AI_INTEGRATION_ARCHITECTURE.md](AI_INTEGRATION_ARCHITECTURE.md).

## 5. Background jobs

> **Implemented** in `backend/src/jobs/` with a `worker` Compose service (unverified in Docker), `JobAttempt` history and a `WorkerHeartbeat` table. `DomainEvent` and the `migrate` service are not built yet.

This section defines the queue. [AUTOMATION_ENGINE_DESIGN.md](AUTOMATION_ENGINE_DESIGN.md) describes how automation uses it.

### 5.1 Models

Both models follow the shared conventions in section 8.

**`Job`**: one unit of work in a PostgreSQL-backed queue.

| Field | Meaning |
|---|---|
| `type` | Registered handler name, for example `email.process_outbox` |
| `payload` | JSON with IDs and parameters; no secrets |
| `status` | `queued`, `running`, `succeeded`, `failed` (retry scheduled), `dead`, `canceled` |
| `priority`, `runAt` | Ordering and earliest start |
| `attempts`, `maxAttempts` | Retry accounting; `maxAttempts` defaults to 3 |
| `lockedBy`, `lockedUntil` | Lease held by a worker |
| `idempotencyKey` | Unique per `(companyId, idempotencyKey)` |
| `jobScheduleId` | Optional link to the schedule that created it |
| `lastError`, `finishedAt` | Outcome |

Index `(status, runAt, priority)`. Deployment-wide work, such as purging old jobs, is fanned out into one job per company so that every job has a `companyId`.

**`JobSchedule`**: a recurring trigger. Fields: `type`, `payload`, `cron` or `intervalSeconds`, `timezone` (defaults to `Company.timezone`), `nextRunAt`, `lastRunAt`, `enabled`, `catchUpPolicy` (`skip` or `run_once`).

### 5.2 Worker

One worker process, `backend/src/jobs/worker.js`, runs the loop:

1. Claim due schedules with `FOR UPDATE SKIP LOCKED`, insert the `Job` with idempotency key `<scheduleId>:<runAt>` and advance `nextRunAt` in the same transaction.
2. Return jobs with expired leases to the queue. Claim runnable jobs in a short transaction using `FOR UPDATE SKIP LOCKED`, set `running`, increment `attempts` and set a lease. Skip suspended companies and cap concurrency per company.
3. Run the handler outside that transaction, extending the lease for long work.
4. Record the outcome only if the worker still owns the lease. Transient errors are rescheduled with exponential backoff and jitter. Permanent errors and jobs that reach `maxAttempts` become `dead` and raise an alert.

Delivery is at least once, so handlers must be idempotent. Handlers take `companyId` from the job row and never from the payload. Services enqueue jobs in the same transaction as the business change. The locking design allows a second worker later without code changes. Finished jobs are pruned after a retention period. On shutdown the worker stops claiming and finishes or releases its jobs.

## 6. Backups and restore

- **Database:** nightly `pg_dump --format=custom` from the `backup` service, plus a dump before migrations. Add WAL archiving if the owner needs a recovery point shorter than one day.
- **Files:** back up files after the database dump. Because bytes are immutable and purged late, every file referenced by the dump is present.
- **Protection:** encrypt before leaving the host, keep at least one off-site copy, and store the encryption key separately from the backups. Configuration and secrets are escrowed apart from the data.
- **Retention:** configurable, starting from the 30 days proposed in [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).
- **Verification:** each run checks the archive with `pg_restore --list` and records success. A missing or failed run alerts through a channel independent of the application.
- **Restore drill:** a scripted restore into an isolated stack compares row counts and samples file checksums. Restored stacks start with email and outbound integrations disabled.
- Replace the `docker exec -t` example in the existing guide, since a TTY can corrupt binary output.

## 7. Operations

- Structured JSON logs to stdout with rotation; no tokens or personal data in logs.
- Healthchecks on every long-running service; `depends_on` with `service_healthy` and `service_completed_successfully`.
- Monitor disk usage, container restarts, certificate expiry, queue age, dead jobs and backup age.
- CI (P0-6) runs lint, typecheck, build, `npm run test:db` against PostgreSQL and a Compose smoke test, then publishes tagged images.
- Size the host from measured load. Start with a modest multi-core host and enough disk for the database, files, local backup staging and growth, and keep resource limits configurable.

## 8. Shared core models

All new models have a UUID `id`, `companyId`, `createdAt` and `updatedAt`. References between tenant-owned rows use composite `(companyId, id)` foreign keys. Money is `Decimal(14,2)`, quantities `Decimal(14,3)`, timestamps are UTC, and business dates are `Date` values interpreted in `Company.timezone`.

Financial and work models (`Project`, `WorkOrder`, `BillableItem`, `Invoice`, `InvoiceLine`, `BillingAllocation`, `NumberSequence`, `IdempotencyKey`, `FinancialAdjustment`, `PayrollPeriod`, `PayrollExport`, `PayrollExportLine`, `RateCard`) are owned by [FINANCIAL_TRACEABILITY_DESIGN.md](FINANCIAL_TRACEABILITY_DESIGN.md).

| Model | Purpose and main fields | Task |
|---|---|---|
| `MachineEquipment` | Equipment installed on a `Machine`: `machineId`, `type`, `brand`, `model`, `serialNumber`, `year`, `installedOn`, `removedOn`, `specifications`. Replaces the nested `Equipment[]` in `src/types/index.ts` | P1-4 |
| `StoredFile` | Metadata for stored bytes: `storageKey`, `fileName`, `mimeType`, `sizeBytes`, `sha256`, `status` (`pending`, `available`, `quarantined`), `uploadedByUserId`, `deletedAt` | P2-3 |
| `DocumentLink` | Attaches a `StoredFile` to any entity: `storedFileId`, `entityType`, `entityId`, `title`, `category`, `accessLevel` (existing `DocumentAccessLevel`). Supersedes `MachineDocument` | P2-3 |
| `StockMovement` | Append-only ledger for `InventoryPart`: `inventoryPartId`, `type` (receipt, consumption, return, adjustment, transfer), signed `quantityDelta`, `unitCost`, source reference, `occurredAt`, `actorUserId`. `quantityInStock` changes only with a movement | P1-10 |
| `Supplier` | Vendor: `name`, `registrationNo`, contact details, `defaultCurrency`, `leadTimeDays`, `status` | P3-2 |
| `PurchaseOrder` | `number` from `NumberSequence`, `supplierId`, `status` (draft, pending_approval, approved, ordered, partially_received, received, canceled), `currency`, `expectedOn`, `approvedByUserId`, `approvedAt`, `orderedAt` | P3-2 |
| `PurchaseOrderLine` | `purchaseOrderId`, optional `inventoryPartId` and `workOrderId`, `description`, `quantity`, `receivedQuantity`, `unitPrice`. Receiving creates a `StockMovement` | P3-2 |
| `MaintenancePlan` | Recurring work for a `machineId` or `machineEquipmentId`: `kind` (service, lubrication, inspection), interval by calendar or usage, `lastPerformedOn`, `nextDueOn`, `leadDays`, `active`. Fills the role of `maintenance_schedules` in [REMINDERS_DESIGN.md](REMINDERS_DESIGN.md) | P2-2 |
| `Certificate` | Compliance record for a machine, equipment item or user: `type`, `issuer`, `certificateNumber`, `issuedOn`, `expiresOn`, `status`. The document is attached through `DocumentLink` | P3-3 |
| `DomainEvent` | Transactional outbox: `type`, `entityType`, `entityId`, `payload`, `occurredAt`, `actorUserId`, `dispatchedAt`. Written in the same transaction as the change; the worker dispatches it to consumers | P1-18 |

`DocumentLink.entityType` is restricted to an allowlist. Because a polymorphic reference cannot carry a composite foreign key, the document service verifies that the target exists in the same company and authorizes access through that target's permissions.

## 9. Acceptance criteria

- On a clean host with no Supabase or MongoDB variables, `docker compose up` applies migrations and serves the UI and `/api/v1/health` over HTTPS.
- Only ports 80 and 443 are reachable from outside the host.
- A deep link reloads correctly, and a queued job survives a worker restart.
- The same images run in a second environment with only configuration changes.
- A restore drill into an empty stack recovers both records and files.

## 10. Open owner decisions

1. Hosting location: on premises or a rented host, and whether the app is reachable from the internet. Public QR access for outside users needs internet reachability.
2. Domain name and certificate source.
3. Local volume or S3-compatible storage, and which object store if the latter.
4. Acceptable data loss and downtime, backup retention and off-site location.
5. SMTP provider and sender domain.
6. Whether to run an AI server at all, and where.

## 11. Implementation tasks

See [DEVELOPER_TASK_LIST.md](DEVELOPER_TASK_LIST.md).

- P0-2 Repair the initial migration
- P0-5 Docker Compose for the v1 stack
- P0-6 CI
- P0-7 Backups and tested restore
- P1-1 Auth hardening
- P1-3 Tenant foreign keys
- P1-4 Machines and equipment
- P1-10 Inventory
- P1-13 Audit
- P1-14 Outbox reliability
- P1-18 Job worker
- P1-19 Supabase removal
- P2-2 Maintenance
- P2-3 File storage
- P2-8 Security review and operations
- P2-9 Legacy removal
- P2-10 Automation engine core
- P2-12 Email service
- P3-2 Purchasing
- P3-3 Compliance
- P3-5 AI platform
