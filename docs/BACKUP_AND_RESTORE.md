# Backup and Restore — Self-Hosted Maskiina.gl

## Goal
Provide a repeatable backup strategy for:
1. PostgreSQL data
2. File storage (documents/images)

This document covers the local PostgreSQL path added for P0-7. Encrypted off-site copies, WAL archiving and production monitoring remain later operations work.

## Current state
- `docker-compose.yml` keeps PostgreSQL on an internal network and does **not** publish port 5432
- Named volume: `postgres_data`
- Optional MinIO profile: `docker compose --profile object-store up`
- Local scripts:
  - `scripts/postgres-backup.sh`
  - `scripts/postgres-restore.sh`
  - `scripts/postgres-restore-drill.sh`

The scripts refuse database hosts other than `localhost`, `127.0.0.1`, `::1` and the Compose service name `postgres`. They do not print passwords or connection URLs.

## Local backup

Against a local `DATABASE_URL`:

```bash
export DATABASE_URL="postgresql://USER:PASSWORD@127.0.0.1:5432/DBNAME"
scripts/postgres-backup.sh
```

Against the Compose stack, without publishing the database port:

```bash
scripts/postgres-backup.sh --compose
```

The dump is written under `backups/` in PostgreSQL custom format. The script then runs `pg_restore --list` to check that the archive can be read. Do not use `docker exec -t` for dumps: a TTY can corrupt binary output.

`backups/` is gitignored. Keep dumps off the application host as well once an off-site target exists.

## Local restore

Restore into a **fresh** local database, never over a production database:

```bash
TARGET_DATABASE_URL="postgresql://USER:PASSWORD@127.0.0.1:5432/FRESH_DB" \
  scripts/postgres-restore.sh --dump backups/postgres_YYYYMMDDTHHMMSSZ.dump
```

If the target database does not exist, the restore script creates it. Use `--no-create` when the empty database is already present.

## Restore drill

The drill creates two throwaway databases, migrates and seeds the source, dumps it, restores into the empty destination, and compares row counts for every public table:

```bash
# From the repository root, with backend dependencies installed
scripts/postgres-restore-drill.sh
```

Expected result: `Restore drill succeeded` and matching table counts. The drill drops the temporary databases and role afterwards. It needs local PostgreSQL admin access through the `postgres` OS user.

Do not point the drill at an existing development, staging or production database.

## File storage
Public QR images currently live in PostgreSQL and are included in the database dump. General document storage is not implemented yet. When files move to a volume or object store:
- back up files after the database dump
- restore the database first, then the matching files

## Later production work
- Nightly schedule and retention (the earlier guide proposed 30 days)
- Encryption before a dump leaves the host
- Off-site copy, with the encryption key stored separately
- Alerting when a backup is missing or fails
- A staging restore that also starts the application and runs smoke tests
