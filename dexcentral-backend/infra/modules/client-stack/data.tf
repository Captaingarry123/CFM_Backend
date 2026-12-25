# The client's data: encryption key, PostgreSQL, document storage, secrets.
#
# WHY these settings:
# - One KMS key per client account. The key never leaves AWS; deleting or
#   disabling it makes the client's data unreadable, which is also how a client
#   can be sure data is gone at the end of a contract.
# - RDS master password is generated and rotated by AWS inside Secrets Manager
#   (manage_master_user_password). It never appears in Terraform state or code.
# - The app connects as the restricted dexcentral_app role (no BYPASSRLS, no
#   DELETE), not the master user. Its connection string is a secret the platform
#   owner fills in once (runbook in infra/README.md).
# - Documents (passports, certificates) go to S3 with versioning and Object Lock
#   in GOVERNANCE mode: a deleted or overwritten file can be recovered, and only
#   a break-glass role can remove a version early.

resource "aws_kms_key" "data" {
  description             = "${local.name} data key (database, documents, logs, secrets)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountAdmin"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "CloudWatchLogs"
        Effect    = "Allow"
        Principal = { Service = "logs.${data.aws_region.current.name}.amazonaws.com" }
        Action    = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
        Resource  = "*"
      },
    ]
  })
  tags = local.tags
}

resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

# ---------------------------------------------------------------- PostgreSQL
resource "aws_db_subnet_group" "this" {
  name       = local.name
  subnet_ids = aws_subnet.data[*].id
  tags       = local.tags
}

resource "aws_security_group" "db" {
  name        = "${local.name}-db"
  description = "PostgreSQL: reachable only from the API containers"
  vpc_id      = aws_vpc.this.id
  tags        = local.tags
}

resource "aws_vpc_security_group_ingress_rule" "db_from_api" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_db_parameter_group" "this" {
  name   = "${local.name}-pg16"
  family = "postgres16"
  # Refuse unencrypted connections.
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  # Log statements slower than 1s so slow screens can be traced to their query.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
  tags = local.tags
}

resource "aws_db_instance" "this" {
  identifier                          = local.name
  engine                              = "postgres"
  engine_version                      = "16"
  instance_class                      = var.db_instance_class
  allocated_storage                   = var.db_allocated_storage_gb
  max_allocated_storage               = var.db_allocated_storage_gb * 10 # grows on its own up to 10x
  storage_type                        = "gp3"
  storage_encrypted                   = true
  kms_key_id                          = aws_kms_key.data.arn
  db_name                             = "dexcentral"
  username                            = "dexcentral_owner" # owns the schema; used only by migrations
  manage_master_user_password         = true
  master_user_secret_kms_key_id       = aws_kms_key.data.arn
  db_subnet_group_name                = aws_db_subnet_group.this.name
  vpc_security_group_ids              = [aws_security_group.db.id]
  parameter_group_name                = aws_db_parameter_group.this.name
  publicly_accessible                 = false
  multi_az                            = local.prod
  backup_retention_period             = local.prod ? 35 : 7 # point-in-time restore window, days
  backup_window                       = "18:00-19:00"       # UTC; night in Asia, evening in Europe
  maintenance_window                  = "sun:19:30-sun:20:30"
  deletion_protection                 = true
  skip_final_snapshot                 = false
  final_snapshot_identifier           = "${local.name}-final"
  copy_tags_to_snapshot               = true
  auto_minor_version_upgrade          = true
  performance_insights_enabled        = true
  performance_insights_kms_key_id     = aws_kms_key.data.arn
  enabled_cloudwatch_logs_exports     = ["postgresql"]
  iam_database_authentication_enabled = false
  tags                                = local.tags
  lifecycle { prevent_destroy = true }
}

# ------------------------------------------------------------------ Secrets
# Created empty. The platform owner puts the values in once (see runbook);
# Terraform never sees them.
resource "aws_secretsmanager_secret" "app_database_url" {
  name        = "${local.name}/app-database-url"
  description = "postgres://dexcentral_app:...@host:5432/dexcentral?sslmode=require  (restricted app role)"
  kms_key_id  = aws_kms_key.data.arn
  tags        = local.tags
}

resource "aws_secretsmanager_secret" "jwt_secret" {
  name        = "${local.name}/jwt-secret"
  description = "Signs session tokens. 48+ random bytes, base64. Changing it signs everyone out."
  kms_key_id  = aws_kms_key.data.arn
  tags        = local.tags
}

# --------------------------------------------------------------- Documents
resource "aws_s3_bucket" "documents" {
  bucket              = "${local.name}-documents-${data.aws_caller_identity.current.account_id}"
  object_lock_enabled = true
  tags                = local.tags
  lifecycle { prevent_destroy = true }
}

resource "aws_s3_bucket_public_access_block" "documents" {
  bucket                  = aws_s3_bucket.documents.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "documents" {
  bucket = aws_s3_bucket.documents.id
  rule { object_ownership = "BucketOwnerEnforced" }
}

resource "aws_s3_bucket_versioning" "documents" {
  bucket = aws_s3_bucket.documents.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_object_lock_configuration" "documents" {
  bucket = aws_s3_bucket.documents.id
  rule {
    default_retention {
      mode = "GOVERNANCE"
      days = 30
    }
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "documents" {
  bucket = aws_s3_bucket.documents.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_policy" "documents" {
  bucket = aws_s3_bucket.documents.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.documents.arn, "${aws_s3_bucket.documents.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

# ------------------------------------------------------------ Malware scan of uploads
# GuardDuty Malware Protection for S3 scans every new object in the documents
# bucket and tags it GuardDutyMalwareScanStatus = NO_THREATS_FOUND, THREATS_FOUND,
# UNSUPPORTED, ACCESS_DENIED or FAILED. The API serves a file only once it is
# tagged NO_THREATS_FOUND; until then the file shows as "being checked".
# Nothing is deleted: a file with a threat stays locked and is reported to the
# client admin, because documents are evidence.
resource "aws_iam_role" "malware_scan" {
  name = "${local.name}-malware-scan"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "malware-protection-plan.guardduty.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "malware_scan" {
  role = aws_iam_role.malware_scan.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "ManageScanEvents"
        Effect    = "Allow"
        Action    = ["events:PutRule", "events:DeleteRule", "events:PutTargets", "events:RemoveTargets", "events:DescribeRule", "events:ListTargetsByRule"]
        Resource  = "arn:aws:events:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:rule/DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*"
        Condition = { StringLike = { "events:ManagedBy" = "malware-protection-plan.guardduty.amazonaws.com" } }
      },
      {
        Sid      = "BucketNotifications"
        Effect   = "Allow"
        Action   = ["s3:PutBucketNotification", "s3:GetBucketNotification", "s3:ListBucket", "s3:GetBucketLocation"]
        Resource = aws_s3_bucket.documents.arn
      },
      {
        Sid      = "ValidationObject"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.documents.arn}/malware-protection-resource-validation-object"
      },
      {
        Sid      = "ScanAndTag"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectTagging", "s3:GetObjectVersionTagging", "s3:PutObjectTagging", "s3:PutObjectVersionTagging"]
        Resource = "${aws_s3_bucket.documents.arn}/*"
      },
      {
        Sid       = "DecryptForScan"
        Effect    = "Allow"
        Action    = ["kms:GenerateDataKey", "kms:Decrypt"]
        Resource  = aws_kms_key.data.arn
        Condition = { StringLike = { "kms:ViaService" = "s3.*.amazonaws.com" } }
      },
    ]
  })
}

resource "aws_guardduty_malware_protection_plan" "documents" {
  role = aws_iam_role.malware_scan.arn
  protected_resource {
    s3_bucket {
      bucket_name = aws_s3_bucket.documents.id
    }
  }
  actions {
    tagging {
      status = "ENABLED"
    }
  }
  tags       = local.tags
  depends_on = [aws_iam_role_policy.malware_scan]
}
