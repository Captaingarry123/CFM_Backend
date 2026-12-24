# DexCentral AWS Organization: the folders (OUs) and the guard rails (SCPs)
# every client account lives under.
#
# WHY an Organization: each client gets its own AWS account (its data, its bill
# line, its blast radius), but DexCentral operates all of them. Guard rails set
# here apply to every account and cannot be switched off from inside one, even
# by someone with admin rights in that account.
#
# Applied once, from the management account, by DexCentral's platform owner.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
}

variable "allowed_regions" {
  description = "Regions client data may live in. Everything else is denied by policy."
  type        = list(string)
}

variable "audit_log_bucket_name" {
  description = "Globally unique name for the organization-wide CloudTrail bucket (in the management account)."
  type        = string
}

resource "aws_organizations_organization" "this" {
  feature_set = "ALL"
  aws_service_access_principals = [
    "cloudtrail.amazonaws.com",
    "guardduty.amazonaws.com",
    "securityhub.amazonaws.com",
    "backup.amazonaws.com",
    "sso.amazonaws.com",
  ]
  enabled_policy_types = ["SERVICE_CONTROL_POLICY", "BACKUP_POLICY"]
}

locals {
  root_id = aws_organizations_organization.this.roots[0].id
}

# Folder layout:
#   Security   – log archive and security tooling accounts (no client data)
#   Shared     – CI/CD, container images, the partner hub
#   Clients    – one account per client
#     Staging    – DexCentral's own test and demo system: fictional data only.
#                  Every release goes here first, then to pilot, then to production.
#     Pilot      – pilot clients (same guard rails, smaller sizing)
#     Production – live clients
resource "aws_organizations_organizational_unit" "security" {
  name      = "Security"
  parent_id = local.root_id
}

resource "aws_organizations_organizational_unit" "shared" {
  name      = "Shared"
  parent_id = local.root_id
}

resource "aws_organizations_organizational_unit" "clients" {
  name      = "Clients"
  parent_id = local.root_id
}

# Under Clients so the test system has exactly the guard rails clients have:
# a release that passes there meets the same restrictions in production.
resource "aws_organizations_organizational_unit" "staging" {
  name      = "Staging"
  parent_id = aws_organizations_organizational_unit.clients.id
}

resource "aws_organizations_organizational_unit" "pilot" {
  name      = "Pilot"
  parent_id = aws_organizations_organizational_unit.clients.id
}

resource "aws_organizations_organizational_unit" "production" {
  name      = "Production"
  parent_id = aws_organizations_organizational_unit.clients.id
}

# ---------------------------------------------------------------------------
# Guard rails (Service Control Policies). Each statement says why it exists.
# ---------------------------------------------------------------------------
data "aws_iam_policy_document" "client_guardrails" {
  # A client account must not leave the organization, or our guard rails,
  # logging and backups would silently stop applying to it.
  statement {
    sid       = "DenyLeavingOrganization"
    effect    = "Deny"
    actions   = ["organizations:LeaveOrganization"]
    resources = ["*"]
  }

  # Nobody turns off the audit trail or threat detection from inside an account.
  statement {
    sid    = "ProtectSecurityServices"
    effect = "Deny"
    actions = [
      "cloudtrail:StopLogging", "cloudtrail:DeleteTrail", "cloudtrail:UpdateTrail",
      "guardduty:DeleteDetector", "guardduty:DisassociateFromMasterAccount", "guardduty:UpdateDetector",
      "securityhub:DisableSecurityHub",
      "config:StopConfigurationRecorder", "config:DeleteConfigurationRecorder",
    ]
    resources = ["*"]
  }

  # No standing use of an account's root user. Root is for break-glass only,
  # done through the management account.
  statement {
    sid       = "DenyRootUser"
    effect    = "Deny"
    actions   = ["*"]
    resources = ["*"]
    condition {
      test     = "StringLike"
      variable = "aws:PrincipalArn"
      values   = ["arn:aws:iam::*:root"]
    }
  }

  # Client data stays in the agreed regions. Global services (IAM, CloudFront,
  # Route 53, WAF for CloudFront, support) are exempt because they have no region.
  statement {
    sid    = "DenyOutsideAllowedRegions"
    effect = "Deny"
    not_actions = [
      "iam:*", "organizations:*", "sts:*", "support:*", "cloudfront:*", "route53:*",
      "route53domains:*", "waf:*", "wafv2:*", "acm:*", "kms:*", "budgets:*", "ce:*",
      "health:*", "trustedadvisor:*", "account:*",
    ]
    resources = ["*"]
    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestedRegion"
      values   = var.allowed_regions
    }
  }

  # Backups and the documents bucket's retention are the client's safety net:
  # nobody inside the account may delete recovery points or vaults.
  statement {
    sid    = "ProtectBackups"
    effect = "Deny"
    actions = [
      "backup:DeleteRecoveryPoint", "backup:DeleteBackupVault", "backup:DeleteBackupVaultLockConfiguration",
      "backup:PutBackupVaultAccessPolicy", "rds:DeleteDBClusterSnapshot", "rds:DeleteDBSnapshot",
    ]
    resources = ["*"]
  }

  # IAM users with long-lived keys are how most leaks happen. People sign in
  # through IAM Identity Center (short sessions, MFA); services use roles.
  statement {
    sid       = "DenyIamUsersAndKeys"
    effect    = "Deny"
    actions   = ["iam:CreateUser", "iam:CreateAccessKey", "iam:CreateLoginProfile"]
    resources = ["*"]
  }
}

resource "aws_organizations_policy" "client_guardrails" {
  name        = "dexcentral-client-guardrails"
  description = "Guard rails for every client account. See infra/modules/organization/main.tf for the reason behind each rule."
  content     = data.aws_iam_policy_document.client_guardrails.json
}

resource "aws_organizations_policy_attachment" "clients" {
  policy_id = aws_organizations_policy.client_guardrails.id
  target_id = aws_organizations_organizational_unit.clients.id
}

# ---------------------------------------------------------------------------
# Organization-wide audit trail: every API call in every account, kept in one
# bucket that client accounts cannot reach or change. Object Lock means even
# DexCentral cannot delete a log entry before the retention ends.
# ---------------------------------------------------------------------------
resource "aws_s3_bucket" "audit" {
  bucket              = var.audit_log_bucket_name
  object_lock_enabled = true
}

resource "aws_s3_bucket_public_access_block" "audit" {
  bucket                  = aws_s3_bucket.audit.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "audit" {
  bucket = aws_s3_bucket.audit.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_object_lock_configuration" "audit" {
  bucket = aws_s3_bucket.audit.id
  rule {
    default_retention {
      mode = "COMPLIANCE"
      days = 400 # a little over a year: covers annual audits and incident look-backs
    }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "audit" {
  bucket = aws_s3_bucket.audit.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "aws:kms" }
    bucket_key_enabled = true
  }
}

data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "audit_bucket" {
  statement {
    sid       = "CloudTrailAclCheck"
    actions   = ["s3:GetBucketAcl"]
    resources = [aws_s3_bucket.audit.arn]
    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }
  }
  statement {
    sid       = "CloudTrailWrite"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.audit.arn}/AWSLogs/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudtrail.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "s3:x-amz-acl"
      values   = ["bucket-owner-full-control"]
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.audit.arn, "${aws_s3_bucket.audit.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "audit" {
  bucket = aws_s3_bucket.audit.id
  policy = data.aws_iam_policy_document.audit_bucket.json
}

resource "aws_cloudtrail" "organization" {
  name                          = "dexcentral-organization-trail"
  s3_bucket_name                = aws_s3_bucket.audit.id
  is_organization_trail         = true
  is_multi_region_trail         = true
  include_global_service_events = true
  enable_log_file_validation    = true # tamper evidence: digest files prove logs weren't edited
  depends_on                    = [aws_s3_bucket_policy.audit]
}

output "organization_id" { value = aws_organizations_organization.this.id }
output "ou_ids" {
  value = {
    security   = aws_organizations_organizational_unit.security.id
    shared     = aws_organizations_organizational_unit.shared.id
    staging    = aws_organizations_organizational_unit.staging.id
    pilot      = aws_organizations_organizational_unit.pilot.id
    production = aws_organizations_organizational_unit.production.id
  }
}
