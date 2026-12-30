# Public QR Access Design

**Status: Implemented and tested locally.** Section 10 lists what remains.

Related: [Handover](DEVELOPER_HANDOVER.md) · [Self-hosted architecture](SELF_HOSTED_ARCHITECTURE.md) · [Supabase removal](SUPABASE_REMOVAL_PLAN.md) · [Security checklist](SECURITY_CHECKLIST.md) · [Demo guide (Danish)](DEMO_GUIDE.md) · [Tasks](DEVELOPER_TASK_LIST.md)

## 1. Goal

Anyone who scans the QR code on a truck, crane, forklift or container sees only technical information that the owning company has approved for that one machine. Staff of the same company who are signed in continue to the internal machine page.

## 2. What was wrong

| Weakness | Fix |
|---|---|
| `/machine/:id?qr` and `isPublicAccess` opened the internal page without login | Removed. Every internal route requires a session |
| Clients chose `qrToken`; `/qr-codes/validate` accepted `publicSlug` or `payloadHash` | The server generates tokens; validation accepts only `qrToken` |
| Any user could list all QR tokens | Listing and management require `managePublicQr` |
| QR codes held JSON with the internal id | QR codes hold the public URL |
| Failed API login fell back to mock login | No fallback; demo login is isolated |
| Hardcoded admin credential in source and docs | Removed. **The owner must rotate that password**, because it remains in git history |

## 3. Flow

```text
Scan  <APP_PUBLIC_URL>/q/<token>
  │
  ├─ signed-in staff ──► POST /api/v1/qr-codes/validate ──► /machine/<id>
  │                         └─ refused (other company, no role) ─┐
  └─ everyone else ─────────────────────────────────────────────► GET /api/v1/public/qr/<token>
```

A machine is public only while all of these hold: the token is active and unexpired, the company is active, the company has enabled public access, the machine exists and its public profile is published. Every refusal returns the same `404 {"success":false,"message":"Not found"}`.

## 4. Data model

Migration `20261230090000_public_qr_access` is additive.

| Model | Purpose |
|---|---|
| `QRCode.publicToken`, `revokedAt` | Globally unique token and revocation time. Existing rows keep `publicToken = null`, so old client-chosen tokens never become public. `publicSlug` and `payloadHash` remain as unused columns |
| `CompanyPublicQrSetting` | One row per company: `enabled` (default off) and `publicFields` |
| `MachinePublicProfile` | One per machine. Data entered for publication, `isPublished`, `approvedAt`, `approvedByUserId` |
| `MachinePublicImage` | Up to 6 approved images per machine, 1 MB each, stored in PostgreSQL |

The profile is a separate, approved snapshot. The public endpoint never selects `Machine.specifications`, `metadata`, `description`, location or status, nor any related table. When `MachineEquipment` arrives (P1-4), the editor may copy values from it into the profile, but publication stays an explicit approval. `MachinePublicImage` is kept apart from `MachineDocument` so that a document, even one marked `public`, cannot leak. P2-3 may move the bytes to `StoredFile`.

## 5. Allowlist

Defined in `backend/src/utils/publicQrFields.js`.

| Field | Source | Default |
|---|---|---|
| `name` | `publicName`, else `Machine.name` | On |
| `category`, `year` | Profile | On |
| `manufacturer`, `model` | `Machine.brand`, `Machine.model` | On |
| `serialNumber` | `Machine.serialNumber` and equipment serials | Off |
| `identificationNumbers` | Fixed keys: VIN, chassis, registration, fleet, asset, container | Off |
| `specifications` | 20 fixed technical keys | Off |
| `equipment` | Type, label, manufacturer, model, year, fixed specification keys | Off |
| `images` | `MachinePublicImage` | Off |

Writes reject unknown keys. Reads copy only known keys with string values, so extra data placed directly in the database is dropped too. The response contains no machine, company or user identifiers. `name`, `brand`, `model` and `serialNumber` follow later edits to the machine; use `publicName` if the internal name contains a customer name.

## 6. API

All paths are under `/api/v1`.

| Endpoint | Access |
|---|---|
| `GET /public/qr/:token` | Anonymous |
| `GET /public/qr/:token/images/:imageId` | Anonymous |
| `POST /qr-codes/validate` `{qrToken}` | `readMachines`, same company |
| `GET`, `PUT /qr-codes/settings` | `managePublicQr` |
| `GET /qr-codes?machineId=`, `GET /qr-codes/:id` | `managePublicQr` |
| `POST /qr-codes` `{machineId, expiresAt?}` | `managePublicQr` |
| `POST /qr-codes/:id/revoke`, `POST /qr-codes/:id/rotate` | `managePublicQr` |
| `GET`, `PUT /qr-codes/machines/:id/profile` | `managePublicQr` |
| `POST /qr-codes/machines/:id/images`, `GET`, `DELETE …/images/:imageId` | `managePublicQr` |
| `GET /auth/me` | Signed in |

The public endpoints ignore `Authorization` and query parameters. Changes to settings, codes, profiles and images are written to `AuditLog` in the same transaction, without the token.

## 7. Permissions

No roles were added. `backend/src/utils/accessControl.js` derives capabilities from the existing roles and `Permission` codes.

| Capability | Granted to |
|---|---|
| `readMachines` | `admin`, `leader`, `technician`, `mechanic`, `blacksmith`, `lagermand`, `driver`, or permission `machines:read`, `time:create`, `public_qr:manage` |
| `manageMachines` | Admin |
| `managePublicQr` | Admin or permission `public_qr:manage` |
| `readTimeEntries` / `readAllTimeEntries` | Existing time-entry rules |

`GET /machines` now requires `readMachines`, so accounts without an internal role (including users created through `POST /users`, which assigns no role) get 403. Assigning roles through an API is P1-2.

## 8. Security measures

- **Tokens:** 256 random bits, base64url. Stored retrievably so admins can reprint labels; only managers can read them. Redacted from backend logs, including the `Referer` header, and API requests from the frontend send no `Referer`.
- **Revocation:** revoke, rotate (keeps any expiry and refuses expired codes), optional expiry, company switch, per-machine unpublish. Deleting a machine revokes its codes.
- **Tenant checks:** the code, machine and profile must share a `companyId`.
- **Images:** JPEG and PNG only, detected by content; EXIF and text metadata removed, including between JPEG scans; served with `nosniff` and a sandbox CSP.
- **Responses:** `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`. Errors on the public surface never include details. The service worker bypasses API and `/q/` requests.
- **Limits:** 120 public requests per minute per IP; 10 failed logins per account and IP in 15 minutes. In memory, per process.
- **Privacy:** anonymous visitors' IP addresses are not stored.
- **Authentication:** `GET /auth/me` restores sessions; suspended companies and deleted roles are rejected; JWT pinned to HS256; constant-time job secret check; `POST /companies` disabled in production; non-leaders see only colleagues' names.
- **Secrets:** production refuses weak `JWT_SECRET`/`EMAIL_JOB_SECRET` and requires an `https` `APP_PUBLIC_URL`. Seeding requires a chosen password, keeps existing passwords on rerun and creates only the admin in production.
- **Frontend:** the third-party script in `index.html` is gone, QR print output is escaped, and `/invoices` and `/arkiv` have the same role guard as the menu.

## 9. Frontend modes

| Mode | How | Behaviour |
|---|---|---|
| API | `VITE_API_URL` set | Only API-backed screens: machine list and creation, machine detail with time history, QR management, settings |
| Demo | `npm run demo` without `VITE_API_URL` | The browser-storage prototype with fictional users. Its QR codes work only for signed-in demo users |
| Unconfigured | Neither | Login is refused |

Demo login lives in `src/demo/demoAuth.ts` and is excluded from production builds. The prototype's sample data is still present in the bundle but unreachable. Each module returns in API mode when it is moved to the backend.

Files: `src/pages/PublicQr.tsx`, `ServerMachines.tsx`, `ServerMachineDetail.tsx`, `ServerSettings.tsx`, `src/components/public-qr/`, `src/lib/publicQr.ts`, `src/lib/appMode.ts`.

**Tests:** `backend/tests/public_qr_unit.test.js`, `backend/tests/public_qr_api.test.js`, `e2e/public-qr.e2e.mjs`.

**Startup:** `npm start` and `npm run dev` in `backend/` run the PostgreSQL server; the Mongo server is under `start:legacy` and `dev:legacy`. `backend/Dockerfile` was switched too but has not been built with Docker.

## 10. Remaining work

- Owner rotates the exposed password.
- P0-5: verify Docker, serve `/q/*` through Nginx and redact tokens there in both the request path and the `Referer` header.
- P1-1: session refresh and revocation; today a session ends after 15 minutes.
- P1-2: role assignment UI.
- P1-4: editing machines, batch QR printing and full equipment data in API mode.
- Scanning with a physical phone camera has not been tested.
