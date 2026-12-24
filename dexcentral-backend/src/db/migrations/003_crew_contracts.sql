-- 003_crew_contracts.sql
-- Crew members (minimal, grows with the crew module) and the contract / job
-- offer letter workflow Ganesh chose on 8 Dec 2026:
--   Crewing Officer drafts -> Crew Superintendent checks -> Crewing Manager approves
--   -> the crew member signs.
-- The history of every document is the audit trail (entity_type 'contract'), so
-- it is append-only and hash-chained like everything else.

create table crew_members (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references clients(id),
  full_name    text not null check (length(trim(full_name)) >= 2),
  rank_code    text not null,                     -- e.g. 'chief-officer'; the role key the person sails as
  nationality  text,
  -- The person's own login, when they have one (crew self-service, contract UID at sign-on).
  -- Lets the server recognise "the crew member named on this contract".
  user_id      uuid references users(id),
  status       text not null default 'active' check (status in ('active', 'inactive')),
  created_by   uuid not null references users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (client_id, user_id)
);
create index crew_members_name_idx on crew_members (client_id, lower(full_name));

create table contract_documents (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  ref              text not null,                 -- CRW-SEA-YY-NNNNNN (contract) or CRW-OFR-YY-NNNNNN (offer letter)
  kind             text not null check (kind in ('contract', 'offer-letter')),
  crew_id          uuid not null references crew_members(id),
  vessel_id        uuid not null references vessels(id),
  rank_code        text not null,
  joining_port     text,
  start_date       date,
  -- MLC Standard A2.5.1: maximum period on board before repatriation is less than 12 months.
  duration_months  int check (duration_months between 1 and 11),
  wage             numeric(12, 2) check (wage is null or wage >= 0),
  currency         text check (currency is null or currency ~ '^[A-Z]{3}$'),
  agreement        text,                          -- CBA or wage agreement name
  notes            text,
  stage            text not null default 'draft'
                   check (stage in ('draft', 'supt_review', 'manager_approval', 'with_crew', 'signed', 'cancelled')),
  created_by       uuid not null references users(id),
  updated_by       uuid not null references users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (client_id, ref)
);
create index contract_documents_vessel_idx on contract_documents (client_id, vessel_id);
create index contract_documents_stage_idx on contract_documents (client_id, stage);

alter table crew_members enable row level security;
alter table crew_members force row level security;
alter table contract_documents enable row level security;
alter table contract_documents force row level security;
create policy tenant_isolation on crew_members       using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on contract_documents using (client_id = app_client_id()) with check (client_id = app_client_id());

-- No delete: a contract is cancelled, never removed; a crew member is made inactive.
grant select, insert, update on crew_members, contract_documents to dexcentral_app;
