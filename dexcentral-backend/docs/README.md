# DexCentral backend

One API for every DexCentral portal: shore departments, vessel ranks, external
partners and the admin panel. Built as a **modular monolith** in TypeScript on
Node.js, with PostgreSQL. Each client runs in its own AWS account.

Read first:
- The plan: https://claude.ai/artifact/4oueRnRAttVhyJR6mM646W
- Decisions and the reasons behind them: [docs/adr](adr/)

## Run it locally

```bash
npm install
./scripts/dev-db.sh            # creates the local database and the two database roles
cp .env.example .env
MIGRATION_DATABASE_URL=postgres://dexcentral_owner:dev_owner_password@localhost:5432/dexcentral npm run migrate
# Optional: demo client with admin, the crewing chain, the management and technical chain, 3 vessels
DEV_SEED=1 DEV_SEED_PASSWORD='choose-12+-chars' \
  MIGRATION_DATABASE_URL=postgres://dexcentral_owner:dev_owner_password@localhost:5432/dexcentral \
  DATABASE_URL=postgres://dexcentral_app:dev_app_password@localhost:5432/dexcentral npm run seed:dev
npm run dev                    # API on http://localhost:4000
npm test                       # needs a PostgreSQL superuser URL in TEST_ADMIN_DATABASE_URL (default postgres/postgres)
```

## Layout

```
src/
  app.ts               builds the HTTP app: request id, security headers, rate limit, auth hook, error handler
  server.ts            starts it
  config.ts            environment variables, validated at startup
  db/
    migrations/*.sql   schema, in plain SQL, applied in order
    migrate.ts         migration runner
    context.ts         runs each request in a transaction tagged with client and user (row-level security)
  shared/              errors, validation, permissions, the RequestIdentity type
  modules/
    auth/              login, token, session checks, logout
    me/                the signed-in user and their vessels today
    admin/             users, vessels, vessel portfolios and leave cover
    audit/             append-only audit trail and the History endpoint
    references/        reference numbers like CRW-SON-27-000877
    maintenance/       planned maintenance (TechDex PMS): equipment, running hours, plans, jobs
    files/             uploading, attaching and opening documents (S3 in AWS, a folder locally)
test/                  API tests against a real PostgreSQL
```

Each module follows the same pattern: routes validate input with zod, check
permissions, then run all their database work in one `withContext` transaction
and write an audit entry in that same transaction.

## Rules every module follows

1. **Tenancy is enforced by the database.** Every table has `client_id` and a
   row-level security policy. The app connects as `dexcentral_app`, which can
   never bypass it. Do not add a table without a policy.
2. **Nothing is deleted.** The app role has no DELETE permission. Records are
   ended, voided or reversed with a reason.
3. **Every change is audited in the same transaction** with `recordAudit`.
   Changes to access, approvals, sign-on/off, planner moves and voids need a reason.
4. **Who and when come from the server**, never from the request body.
5. **Every list is paged.** Clients have up to 1,050+ vessels.
6. **Errors** return `{ error, message, details?, requestId }`. Quote the
   request id when reporting a problem; it appears in every log line.

## API so far (Phase 1)

| Method | Path | Who |
|---|---|---|
| POST | /api/v2/auth/login | anyone (rate limited, account lockout) |
| POST | /api/v2/auth/refresh, /api/v2/auth/logout | signed in |
| GET | /api/v2/me, /api/v2/me/vessels | signed in |
| GET | /api/v2/vessels, /api/v2/vessels/:id | signed in, filtered to the vessels they may see |
| POST, GET, PATCH | /api/v2/admin/users[/:id] | client admin |
| POST, PATCH | /api/v2/admin/vessels[/:id] | client admin |
| POST | /api/v2/admin/vessel-assignments | client admin |
| POST | /api/v2/admin/vessel-assignments/:id/end | department manager or client admin |
| POST | /api/v2/admin/leave-cover | department manager or client admin |
| GET | /api/v2/admin/users/:id/portfolio | client admin |
| GET | /api/v2/suppliers?search=&status= | shore staff |
| POST | /api/v2/suppliers | Purchasing and positions that may ask for spending; starts the screening |
| PATCH, POST | /api/v2/suppliers/:id, /:id/merge | Purchasing Manager, Vendor Manager |
| POST | /api/v2/suppliers/:id/screen | the same, and Risk & Compliance |
| GET | /api/v2/department-reports | signed in; the reports they send, receive or may read |
| GET | /api/v2/admin/approval-rules | client admin, Managing Director, Risk & Compliance. A change is a workflow record (APL) that the Managing Director confirms |
| GET | /api/v2/maintenance/summary, /equipment, /plans, /jobs (?vesselId=) | the ship's crew; Technical, QHSE, directors ashore for their vessels |
| POST, PATCH | /api/v2/maintenance/equipment, /plans | head of department on board, Master, Technical ashore |
| POST | /api/v2/maintenance/readings, /jobs | everyone on board; jobs also Technical ashore |
| POST | /api/v2/maintenance/jobs/:id/close-out, /progress, /postponement, /cancel | the job's rank or above; the last two the head of department. See its [README](../src/modules/maintenance/README.md) |
| POST | /api/v2/files | signed in; PDF, JPG, PNG, DOCX, XLSX up to 10 MB |
| GET | /api/v2/files/:id | its uploader until it is attached, then whoever may read its record; only after a clean virus scan |
| GET | /api/v2/audit?entityType=&entityId= | depends on the record |
