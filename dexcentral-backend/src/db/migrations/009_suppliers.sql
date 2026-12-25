-- ---------------------------------------------------------------------------
-- 009: Supplier list (Purchasing).
--
-- One entry for each supplier, so that spending, screening and later purchase
-- orders speak about the same company. Purchasing keeps the entry; its status is
-- only changed by the sanctions and KYC screening (workflow SCR), never by hand.
--
-- merged_into: a double entry points to the one that stays. It is not deleted,
-- because older requests refer to it.
-- Bank details are not kept here: see workflow BNK.
-- ---------------------------------------------------------------------------
create table suppliers (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references clients(id),
  name            text not null check (length(trim(name)) between 2 and 200),
  name_key        text not null,           -- for comparing, see suppliers/names.ts
  country         text not null check (country ~ '^[A-Z]{2}$'),
  supplies        text,
  registration_no text,
  contact_name    text,
  email           text,
  phone           text,
  status          text not null default 'new' check (status in ('new', 'clear', 'suspended', 'blacklisted')),
  next_screening  date,
  merged_into     uuid references suppliers(id) check (merged_into <> id),
  created_by      uuid not null references users(id),
  created_at      timestamptz not null default now(),
  updated_by      uuid not null references users(id),
  updated_at      timestamptz not null default now()
);
create unique index supplier_once_per_country on suppliers (client_id, name_key, country) where merged_into is null;

alter table suppliers enable row level security;
alter table suppliers force row level security;
create policy tenant_isolation on suppliers using (client_id = app_client_id()) with check (client_id = app_client_id());
grant select, insert, update on suppliers to dexcentral_app;

create index workflow_records_party_idx on workflow_records (client_id, (data->>'partyRef')) where workflow = 'SCR';
