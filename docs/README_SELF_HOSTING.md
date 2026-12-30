# Self-Hosting — Maskiina.gl

## Goal
Run Maskiina.gl on the company server with Docker Compose, PostgreSQL and Nginx. No Supabase or MongoDB is required for this stack.

## Prerequisites
- Docker Engine and Docker Compose v2
- A host that can publish ports 80 and 443, or alternate `HTTP_PORT` / `HTTPS_PORT` values

## Configure
1. Copy `.env.example` to `.env`.
2. Replace placeholder secrets. `JWT_SECRET` must be a random value of at least 32 characters. Production startup rejects `change-me` values.
3. Set `APP_PUBLIC_URL` and `CORS_ORIGIN` to the HTTPS URL users will open. If `HTTPS_PORT` is not 443, include that port in both URLs, for example `https://localhost:8443`.
4. Keep `.env` out of git.

Generate secrets locally, for example:

```bash
openssl rand -hex 32
```

## Start the stack

```bash
docker compose up --build
```

On startup Compose:
1. waits for PostgreSQL
2. runs migrations through `backend/src/scripts/migrateCompose.js`
3. starts `backend/src/server.js`
4. starts the job worker
5. serves the built frontend and `/api/v1` through Nginx

The first Prisma migration still contains a UTF-8 BOM, so plain `prisma migrate deploy` fails on an empty database. The Compose migrate service copies the Prisma folder to a temporary directory, strips the BOM from those copies, and leaves the committed migration files unchanged. `npm run prisma:migrate:local` remains the local development path. Repairing the committed migration is task P0-2 and still needs owner approval.

If `docker/certs/fullchain.pem` and `docker/certs/privkey.pem` are present, Nginx uses them. Otherwise it generates a local self-signed certificate. Camera-based QR scanning needs HTTPS.

Open `https://localhost` (or the configured host). The API health check is `https://localhost/api/v1/health`. Readiness is `https://localhost/api/v1/ready`.

Create the first company and administrator after the stack is healthy:

```bash
docker compose exec backend node src/scripts/seed.js
```

Set `SEED_PASSWORD` or `SEED_ADMIN_PASSWORD` in the backend environment first. The seed refuses short or placeholder passwords.

## What is not published
- PostgreSQL port 5432
- Backend port 3000
- Optional MinIO ports

Only Nginx is reachable from the host. PostgreSQL stays on an internal network. The backend and worker also join the egress network so they can reach an external SMTP relay.

## Logs
Nginx access logs redact public QR tokens in `/q/<token>` and `/api/v1/public/qr/<token>`, including the Referer header. The backend already redacts the same tokens.

## Backup and restore
See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).

## Security
See [SECURITY_CHECKLIST.md](SECURITY_CHECKLIST.md) and [DEPLOYMENT_CHECKLIST.md](DEPLOYMENT_CHECKLIST.md).
