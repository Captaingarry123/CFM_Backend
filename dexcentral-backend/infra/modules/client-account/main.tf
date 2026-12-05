# One AWS account per client, named for the client.
#
# WHY: the client owns its data (contract), and a separate account makes that
# real: its own database, its own encryption keys, its own bill line, and no
# shared resource where one client's mistake or breach reaches another.
# DexCentral operates the account through a role (no passwords, no keys).
#
# Creating an account needs a unique email the client or DexCentral controls,
# e.g. aws+acme@dexcentral.example. That mailbox receives AWS notices for the account.

terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.80" }
  }
}

variable "client_code" {
  description = "Short client code, lowercase letters and digits, e.g. 'acme'. Used in names and tags."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9]{1,19}$", var.client_code))
    error_message = "client_code: 2-20 lowercase letters/digits, starting with a letter."
  }
}

variable "client_legal_name" {
  description = "Client's company name, shown as the AWS account name, e.g. 'Acme Shipping Pte Ltd'."
  type        = string
}

variable "account_email" {
  description = "Unique email for the account's AWS notices."
  type        = string
}

variable "parent_ou_id" {
  description = "Pilot or Production OU id (from the organization module)."
  type        = string
}

resource "aws_organizations_account" "this" {
  name      = "DexCentral - ${var.client_legal_name}"
  email     = var.account_email
  parent_id = var.parent_ou_id
  # DexCentral operators reach the account by assuming this role from the
  # management account. Day-to-day access goes through IAM Identity Center.
  role_name = "OrganizationAccountAccessRole"

  # Closing a client's account is a business decision with a data-return step
  # first (export, hand-over). Terraform must never do it as a side effect.
  close_on_deletion = false
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [role_name]
  }

  tags = {
    "dexcentral:client"     = var.client_code
    "dexcentral:data-owner" = var.client_legal_name
  }
}

output "account_id" { value = aws_organizations_account.this.id }
output "operator_role_arn" { value = "arn:aws:iam::${aws_organizations_account.this.id}:role/OrganizationAccountAccessRole" }
