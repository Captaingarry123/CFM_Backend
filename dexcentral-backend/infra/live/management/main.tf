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

output "client_accounts" {
  value = { for k, m in module.client_account : k => { account_id = m.account_id, operator_role_arn = m.operator_role_arn } }
}
