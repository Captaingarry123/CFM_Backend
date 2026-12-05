#!/usr/bin/env bash
# Creates a local development database with an owner role (for migrations) and
# the restricted app role. Local development only; AWS uses Terraform.
set -euo pipefail
DB=${1:-dexcentral}
psql_admin() { sudo -u postgres psql -v ON_ERROR_STOP=1 "$@"; }
psql_admin -c "do \$\$ begin
  if not exists (select 1 from pg_roles where rolname='dexcentral_owner') then create role dexcentral_owner login password 'dev_owner_password' createrole; end if;
  if not exists (select 1 from pg_roles where rolname='dexcentral_app') then create role dexcentral_app login password 'dev_app_password'; end if;
end \$\$;"
psql_admin -c "alter role dexcentral_app login password 'dev_app_password'"
psql_admin -tc "select 1 from pg_database where datname='$DB'" | grep -q 1 || psql_admin -c "create database $DB owner dexcentral_owner"
psql_admin -d "$DB" -c "create extension if not exists pgcrypto; create extension if not exists btree_gist;"
echo "Database $DB ready. Now run: npm run migrate"
