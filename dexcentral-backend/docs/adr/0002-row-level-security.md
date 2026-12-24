# 2. Tenant and vessel isolation in the database (row-level security)

Date: 2026-12-05. Status: accepted.

## Context
The old backend filtered by client in 33 hand-written helpers. One forgotten
filter let any user download any seafarer's passport.

## Decision
Every table carries `client_id` and has a PostgreSQL row-level security policy
comparing it to `app.client_id`, which the API sets at the start of each
request's transaction (`src/db/context.ts`). The API connects as
`dexcentral_app`, which is not the table owner and cannot bypass the policy.

`users` is the one table whose policy is not forced on the owner, because login
must find a user by email before the client is known. That lookup is a single
small `security definer` function (`auth_find_user_for_login`).

## Consequences
A query that forgets a filter returns nothing instead of another client's data.
Tests check this directly (`test/core.test.ts`, "client isolation").
New tables must add a policy in their migration.
