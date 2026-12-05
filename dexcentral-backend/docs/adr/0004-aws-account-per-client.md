# ADR 0004: One AWS account per client, in DexCentral's AWS Organization

**Status:** accepted (plan decision, Dec 2026). Code: `infra/`.

## Context
Clients own their data under contract. Ganesh wants each client's data in an
AWS account named for the client, operated by DexCentral. Clients run 350 to
1,000+ vessels and hold passport and medical data.

## Decision
- Each client gets its own AWS account under DexCentral's Organization (Clients/Pilot
  or Clients/Production), with its own VPC, PostgreSQL, document bucket and KMS key.
- Guard rails (SCPs) applied from the management account cannot be switched off from
  inside a client account: no leaving the org, no disabling audit or threat
  detection, no root user, agreed regions only, no deleting backups, no IAM users.
- Inside the account, row-level security still isolates by client id (ADR 0002), so a
  shared deployment remains possible for small clients later without code changes.
- Secrets are never in code or Terraform state: the database owner password is
  AWS-managed and rotated; the app and token secrets are put in by the platform owner.

## Consequences
- + Hard isolation; clean data hand-back (export, then close the account); per-client cost.
- + A breach or mistake in one account cannot reach another.
- − Fixed cost per client (NAT gateways, RDS, load balancer): roughly a few hundred USD a
  month for a pilot before data volume. Small clients may later share an account.
- − Releases go to every account; the deploy pipeline must loop over clients.

## Not chosen
- *Client-owned accounts (in the client's own Organization):* the client's admins could
  turn off our guard rails or delete data we are responsible for operating.
- *One shared account for all clients:* simpler, but one bad query or leaked key
  reaches every client's data.
