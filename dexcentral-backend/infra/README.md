# DexCentral on AWS: one account per client

This folder is the AWS setup as code (Terraform). Nothing here has been applied
yet. The AWS organization is created after the frontend is finished (end of December).

## The shape

```
DexCentral AWS Organization (management account, owned by DexCentral's platform owner)
├── Security     log archive, security tooling (no client data)
├── Shared       CI/CD, container images (ECR), partner hub
└── Clients
    ├── Pilot        "DexCentral - Acme Shipping Pte Ltd"   ← one account per client
    └── Production   "DexCentral - <client legal name>"
```

Each client account holds that client's whole system and data:

```
Browser / ship ──HTTPS──> CloudFront ──/api/*──> Load balancer + WAF ──> API containers (ECS Fargate, 2+ tasks, 3 zones)
                              │                                               │
                              └── website files (private S3)                  ├── PostgreSQL 16 (RDS, encrypted, Multi-AZ in production)
                                                                              └── Documents (S3, encrypted, versioned, Object Lock)
One KMS key per client encrypts the database, documents, logs and secrets.
```

**Why one account per client:** the contract says the client owns its data. A
separate account makes that true in practice: separate database, separate keys,
separate bill line, and a mistake or breach in one client cannot reach another.
DexCentral operates every account through a role; nobody holds passwords or
access keys for client accounts.

## What each file does

| Path | What | Who applies it |
|---|---|---|
| `modules/organization` | OUs, guard rails (SCPs), organization-wide audit trail | Platform owner, once |
| `modules/client-account` | Creates the client's AWS account, named for the client | Platform owner, per client |
| `modules/client-stack` | Network, database, documents, API, website, firewall, backups, alarms | Platform owner, per client |
| `live/management` | Root that uses the first two modules | |
| `live/client` | Root that uses `client-stack` inside one client account | |

## Guard rails every client account gets (cannot be switched off from inside)

- Cannot leave the organization.
- Cannot stop or change CloudTrail, GuardDuty, Security Hub or AWS Config.
- Root user blocked (break-glass only, from the management account).
- Only the agreed regions can be used.
- Backups and database snapshots cannot be deleted.
- No IAM users or access keys: people sign in through IAM Identity Center with MFA; services use roles.

## Recovery and protection

| | Setting |
|---|---|
| Database restore | Any second in the last 35 days (production), 7 days (pilot) |
| Daily backups | Kept 90 days in a locked vault; optional copy to a second region |
| Documents | Every version kept; deletes recoverable for 30 days |
| Audit trail | Organization CloudTrail, Object Lock (compliance mode), 400 days, tamper-evident digests |
| Encryption | KMS at rest everywhere; TLS 1.2+ in transit; database refuses unencrypted connections |
| Availability | 2+ API tasks across 3 zones, rolling deploys that roll back on failed health checks |

What this does **not** cover yet, so nobody assumes it does: ship store-and-forward
sync service, background worker, reports/PDF service and partner hub (they get
added to `client-stack` as each service is built); SSO configuration for staff;
a DNS zone per client (DNS records are created by hand for now, see step 4).

## First-time setup (platform owner, end of December)

1. **Management account.** Create it with the company email, turn on MFA for
   root, then lock the root credentials away. Create one admin through IAM
   Identity Center.
2. **State storage.** Create an S3 bucket (versioned, encrypted, public access
   blocked) and a DynamoDB table `terraform-locks` (key `LockID`). Write
   `infra/live/backend.hcl`:
   ```hcl
   bucket         = "dexcentral-terraform-state-<random>"
   region         = "ap-south-1"
   dynamodb_table = "terraform-locks"
   encrypt        = true
   ```
3. **Organization and client accounts.**
   ```sh
   cd infra/live/management
   cp clients.tfvars.example clients.tfvars   # edit: regions, audit bucket name, clients
   terraform init -backend-config=../backend.hcl -backend-config="key=management.tfstate"
   terraform plan -var-file=clients.tfvars    # read the plan
   terraform apply -var-file=clients.tfvars
   ```
4. **Certificates and DNS** for each client (by hand for now): an ACM certificate
   in the client's region covering `origin.<client domain>`, and one in us-east-1
   covering `<client domain>`. After step 5, point `<client domain>` at the
   CloudFront output and `origin.<client domain>` at the load balancer output.
5. **Client environment.**
   ```sh
   cd infra/live/client
   cp acme.tfvars.example acme.tfvars         # edit
   terraform init -reconfigure -backend-config=../backend.hcl -backend-config="key=clients/acme.tfstate"
   terraform plan -var-file=acme.tfvars
   terraform apply -var-file=acme.tfvars
   ```
6. **Secrets (never in code or Terraform state).** From a short-lived admin session:
   ```sh
   # Session-token signing key
   aws secretsmanager put-secret-value --secret-id dx-acme/jwt-secret --secret-string "$(openssl rand -base64 48)"
   # App connection: a random password, stored only here. The migration task reads
   # this same secret and sets dexcentral_app's password from it, so no person types it anywhere.
   APP_PW="$(openssl rand -base64 36 | tr -d '/+=')"
   aws secretsmanager put-secret-value --secret-id dx-acme/app-database-url \
     --secret-string "postgres://dexcentral_app:${APP_PW}@<db_endpoint>:5432/dexcentral?sslmode=require"
   unset APP_PW
   ```
   To rotate the app password later: put a new value, run the migration task, then
   force a new deployment of the API service.
7. **Release.** Build and push the image (`Dockerfile` in the backend root), run
   the migration task (`aws ecs run-task` with the `migrate_task_definition`
   output, in the app subnets and API security group), then update
   `api_image` and apply. Upload the frontend build to `website_bucket` and
   invalidate the CloudFront cache.
8. **Confirm the alarm email** sent by SNS after the first apply.

## Release order and the test system

DexCentral keeps its own **test and demo system** next to the real ones (Ganesh,
24 Dec 2026): account "DexCentral - Test and demo system" in the Staging folder,
created by `test_system` in `live/management`, and set up like a client with
`live/client/dxtest.tfvars.example` (`environment = "staging"`). It has the same
guard rails as client accounts and is sized like a pilot.

- **Fictional data only.** Load it with `npm run seed:dev` (needs `DEV_SEED=1`) or
  by hand. Never copy a client's data into it, not even for a demo.
- **Every release goes in this order:** test system, then pilot clients, then
  production clients. The same image digest moves along; nothing is rebuilt
  between steps.
- Demos to prospective clients are given from the test system.


The container image lives in the Shared account's ECR. Its repository policy
must allow pulls from each client account (add the account id when onboarding).

## Checks run on this code

`terraform fmt` and `terraform validate` pass for both roots (Terraform 1.9,
AWS provider 5.80). No `plan` has been run: that needs the real accounts.
`.terraform.lock.hcl` is not committed yet; run `terraform providers lock
-platform=linux_amd64 -platform=darwin_arm64` on first init and commit it.
