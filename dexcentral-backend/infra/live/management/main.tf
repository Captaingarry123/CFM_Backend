# Root for the management account: the organization, its guard rails, and one
# AWS account per client. Applied by DexCentral's platform owner only.
#
#   terraform init   (state backend: see infra/README.md, bootstrap step)
#   terraform plan -var-file=clients.tfvars
#
# Adding a client = adding one entry to `clients` in clients.tfvars.

terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
  backend "s3" {} # bucket/key/region/lock table passed with -backend-config (README)
}

variable "home_region" {
  type    = string
  default = "ap-south-1"
}

variable "allowed_regions" {
  type = list(string)
}

variable "audit_log_bucket_name" {
  type = string
}

variable "clients" {
  description = "One entry per client. stage = 'pilot' or 'production'."
  type = map(object({
    legal_name    = string
    account_email = string
    stage         = string
  }))
  default = {}
}

variable "test_system" {
  description = <<-EOT
    DexCentral's own test and demo system (Ganesh, 24 Dec 2026): one account with
    fictional data only, where every release is tested and demos are given before
    any client gets it. null = not created yet.
  EOT
  type = object({
    account_email = string
  })
  default = null
}

provider "aws" {
  region = var.home_region
  default_tags {
    tags = { "dexcentral:managed-by" = "terraform", "dexcentral:root" = "management" }
  }
}

module "organization" {
  source                = "../../modules/organization"
  allowed_regions       = var.allowed_regions
  audit_log_bucket_name = var.audit_log_bucket_name
}

module "client_account" {
  for_each          = var.clients
  source            = "../../modules/client-account"
  client_code       = each.key
  client_legal_name = each.value.legal_name
  account_email     = each.value.account_email
  parent_ou_id      = each.value.stage == "production" ? module.organization.ou_ids.production : module.organization.ou_ids.pilot
}

module "test_system_account" {
  count             = var.test_system == null ? 0 : 1
  source            = "../../modules/client-account"
  client_code       = "dxtest"
  client_legal_name = "Test and demo system"
  account_email     = var.test_system.account_email
  parent_ou_id      = module.organization.ou_ids.staging
}

output "test_system_account" {
  value = var.test_system == null ? null : {
    account_id        = module.test_system_account[0].account_id
    operator_role_arn = module.test_system_account[0].operator_role_arn
  }
}

output "client_accounts" {
  value = { for k, m in module.client_account : k => { account_id = m.account_id, operator_role_arn = m.operator_role_arn } }
}
