# Backups and alarms: how we find out something is wrong, and how we get data back.
#
# Recovery targets this gives (write them into the client contract):
#   - Database: restore to any second in the last 35 days (production), RDS point-in-time.
#   - Daily AWS Backup copies kept 90 days in a locked vault (nobody can delete early),
#     optionally copied to a second region.
#   - Documents: every version kept; deletes recoverable for 30 days (Object Lock).

resource "aws_backup_vault" "this" {
  name        = local.name
  kms_key_arn = aws_kms_key.data.arn
  tags        = local.tags
}

# Vault Lock: recovery points cannot be deleted before they expire, by anyone.
resource "aws_backup_vault_lock_configuration" "this" {
  backup_vault_name  = aws_backup_vault.this.name
  min_retention_days = 7
  max_retention_days = 400
}

resource "aws_backup_plan" "this" {
  name = local.name
  rule {
    rule_name         = "daily"
    target_vault_name = aws_backup_vault.this.name
    schedule          = "cron(0 17 * * ? *)" # 17:00 UTC daily
    lifecycle { delete_after = 90 }
    dynamic "copy_action" {
      for_each = var.backup_copy_region == "" ? [] : [var.backup_copy_region]
      content {
        destination_vault_arn = "arn:aws:backup:${copy_action.value}:${data.aws_caller_identity.current.account_id}:backup-vault:${local.name}"
        lifecycle { delete_after = 90 }
      }
    }
  }
  tags = local.tags
}

data "aws_iam_policy_document" "backup_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "${local.name}-backup"
  assume_role_policy = data.aws_iam_policy_document.backup_assume.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_backup_selection" "this" {
  name         = local.name
  plan_id      = aws_backup_plan.this.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_db_instance.this.arn]
}

# ------------------------------------------------------------------ Alarms
resource "aws_sns_topic" "alarms" {
  name              = "${local.name}-alarms"
  kms_master_key_id = aws_kms_key.data.id
  tags              = local.tags
}

resource "aws_sns_topic_subscription" "alarm_email" {
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

locals {
  alarms = {
    api-5xx = {
      description = "The API returned server errors. Check Sentry and /dexcentral/${var.client_code}/api logs by request id."
      namespace   = "AWS/ApplicationELB"
      metric      = "HTTPCode_Target_5XX_Count"
      dimensions  = { LoadBalancer = aws_lb.this.arn_suffix }
      statistic   = "Sum"
      threshold   = 10
      comparison  = "GreaterThanThreshold"
    }
    api-unhealthy = {
      description = "An API task is failing health checks."
      namespace   = "AWS/ApplicationELB"
      metric      = "UnHealthyHostCount"
      dimensions  = { LoadBalancer = aws_lb.this.arn_suffix, TargetGroup = aws_lb_target_group.api.arn_suffix }
      statistic   = "Maximum"
      threshold   = 0
      comparison  = "GreaterThanThreshold"
    }
    db-cpu = {
      description = "Database CPU high for 10 minutes. Check Performance Insights for the slow query."
      namespace   = "AWS/RDS"
      metric      = "CPUUtilization"
      dimensions  = { DBInstanceIdentifier = aws_db_instance.this.identifier }
      statistic   = "Average"
      threshold   = 80
      comparison  = "GreaterThanThreshold"
    }
    db-storage = {
      description = "Database free storage below 5 GB."
      namespace   = "AWS/RDS"
      metric      = "FreeStorageSpace"
      dimensions  = { DBInstanceIdentifier = aws_db_instance.this.identifier }
      statistic   = "Minimum"
      threshold   = 5368709120
      comparison  = "LessThanThreshold"
    }
    waf-blocks = {
      description = "The web firewall is blocking many requests: a possible attack, or a rule blocking real users."
      namespace   = "AWS/WAFV2"
      metric      = "BlockedRequests"
      dimensions  = { WebACL = aws_wafv2_web_acl.api.name, Region = data.aws_region.current.name, Rule = "ALL" }
      statistic   = "Sum"
      threshold   = 500
      comparison  = "GreaterThanThreshold"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each            = local.alarms
  alarm_name          = "${local.name}-${each.key}"
  alarm_description   = each.value.description
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = each.value.dimensions
  statistic           = each.value.statistic
  threshold           = each.value.threshold
  comparison_operator = each.value.comparison
  period              = 300
  evaluation_periods  = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}

# ------------------------------------------------------------------ Outputs
output "website_bucket" { value = aws_s3_bucket.web.bucket }
output "cloudfront_distribution_id" { value = aws_cloudfront_distribution.this.id }
output "cloudfront_domain" {
  description = "Point the client's DNS name (CNAME/alias) here."
  value       = aws_cloudfront_distribution.this.domain_name
}
output "load_balancer_dns" {
  description = "Point api_origin_domain (DNS alias) here."
  value       = aws_lb.this.dns_name
}
output "db_endpoint" { value = aws_db_instance.this.address }
output "db_master_secret_arn" {
  description = "AWS-managed owner password (rotated by AWS). Used once to create the app role."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}
output "ecs_cluster" { value = aws_ecs_cluster.this.name }
output "migrate_task_definition" { value = aws_ecs_task_definition.migrate.arn }
output "app_subnet_ids" { value = aws_subnet.app[*].id }
output "api_security_group_id" { value = aws_security_group.api.id }
output "secrets_to_fill" {
  value = {
    app_database_url = aws_secretsmanager_secret.app_database_url.name
    jwt_secret       = aws_secretsmanager_secret.jwt_secret.name
  }
}
