# Inputs for one client's DexCentral environment. Applied inside the client's
# own AWS account (see live/client). Sizing defaults suit a pilot; production
# overrides them in the client's tfvars file.

variable "client_code" {
  description = "Short client code, e.g. 'acme'. Prefixes every resource name."
  type        = string
}

variable "environment" {
  description = "'staging' (DexCentral's test and demo system, fictional data only), 'pilot' or 'production'. Production turns on Multi-AZ and deletion protection everywhere; staging is sized like pilot."
  type        = string
  validation {
    condition     = contains(["staging", "pilot", "production"], var.environment)
    error_message = "environment must be 'staging', 'pilot' or 'production'."
  }
}

variable "domain_name" {
  description = "Public hostname for this client's DexCentral, e.g. 'acme.dexcentral.example'. DNS is managed outside this module."
  type        = string
}

variable "api_origin_domain" {
  description = "Hostname CloudFront uses to reach the load balancer, e.g. 'origin.acme.dexcentral.example'. Create a DNS alias to the load balancer; api_certificate_arn must cover it."
  type        = string
}

variable "api_certificate_arn" {
  description = "ACM certificate (in this region) for the load balancer."
  type        = string
}

variable "web_certificate_arn" {
  description = "ACM certificate in us-east-1 for CloudFront (CloudFront only reads certificates from us-east-1)."
  type        = string
}

variable "api_image" {
  description = "Backend container image with an immutable tag or digest, from the shared ECR repository."
  type        = string
}

variable "vpc_cidr" {
  description = "Private address range. Must not overlap other client VPCs if they are ever peered (they are not today)."
  type        = string
  default     = "10.20.0.0/16"
}

variable "db_instance_class" {
  description = "RDS size. Pilot: db.t4g.medium. ~350 vessels: db.r6g.large. 1,000+ vessels: db.r6g.xlarge, then measure."
  type        = string
  default     = "db.t4g.medium"
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 50
}

variable "api_cpu" {
  description = "Fargate CPU units per API task (1024 = 1 vCPU)."
  type        = number
  default     = 512
}

variable "api_memory" {
  description = "Fargate memory (MiB) per API task."
  type        = number
  default     = 1024
}

variable "api_min_tasks" {
  description = "Never fewer than 2 in production, so one task failing or deploying never takes the service down."
  type        = number
  default     = 2
}

variable "api_max_tasks" {
  type    = number
  default = 6
}

variable "alarm_email" {
  description = "Where alarms go (DexCentral on-call). Confirm the SNS subscription email after the first apply."
  type        = string
}

variable "backup_copy_region" {
  description = "Second region for backup copies, inside the client's allowed regions. Empty disables the copy."
  type        = string
  default     = ""
}
