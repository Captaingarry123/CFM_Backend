# Root for one client's environment, applied inside that client's own account.
# One state file per client (key = clients/<code>.tfstate), one tfvars per client.
#
#   terraform init -backend-config=../backend.hcl -backend-config="key=clients/acme.tfstate"
#   terraform plan -var-file=acme.tfvars

terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
  backend "s3" {}
}

variable "region" { type = string }
variable "client_account_id" { type = string }
variable "client_code" { type = string }
variable "environment" { type = string }
variable "domain_name" { type = string }
variable "api_origin_domain" { type = string }
variable "api_certificate_arn" { type = string }
variable "web_certificate_arn" { type = string }
variable "api_image" { type = string }
variable "alarm_email" { type = string }
variable "sizing" {
  description = "Optional overrides: db_instance_class, db_allocated_storage_gb, api_cpu, api_memory, api_min_tasks, api_max_tasks."
  type        = map(any)
  default     = {}
}
variable "backup_copy_region" {
  type    = string
  default = ""
}

# Terraform runs in the management account and steps into the client's account
# through the operator role. Nobody holds keys for client accounts.
provider "aws" {
  region = var.region
  assume_role {
    role_arn     = "arn:aws:iam::${var.client_account_id}:role/OrganizationAccountAccessRole"
    session_name = "terraform-${var.client_code}"
  }
  default_tags {
    tags = { "dexcentral:managed-by" = "terraform", "dexcentral:client" = var.client_code }
  }
}

module "stack" {
  source                  = "../../modules/client-stack"
  client_code             = var.client_code
  environment             = var.environment
  domain_name             = var.domain_name
  api_origin_domain       = var.api_origin_domain
  api_certificate_arn     = var.api_certificate_arn
  web_certificate_arn     = var.web_certificate_arn
  api_image               = var.api_image
  alarm_email             = var.alarm_email
  backup_copy_region      = var.backup_copy_region
  db_instance_class       = lookup(var.sizing, "db_instance_class", "db.t4g.medium")
  db_allocated_storage_gb = lookup(var.sizing, "db_allocated_storage_gb", 50)
  api_cpu                 = lookup(var.sizing, "api_cpu", 512)
  api_memory              = lookup(var.sizing, "api_memory", 1024)
  api_min_tasks           = lookup(var.sizing, "api_min_tasks", 2)
  api_max_tasks           = lookup(var.sizing, "api_max_tasks", 6)
}

output "stack" { value = module.stack }
