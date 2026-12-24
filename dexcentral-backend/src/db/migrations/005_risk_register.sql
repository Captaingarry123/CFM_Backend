-- ---------------------------------------------------------------------------
-- 005: Risk register and key risk indicators (Risk & Compliance).
--
-- Each client owns its register. R1 loads the starter register once and then
-- edits it. Indicator limits change only through an approved limit-change
-- workflow (KCH), so every limit has a recorded reason and approver.
-- Indicator VALUES are not stored here: the indicator service will calculate
-- them from department data when those modules exist.
-- ---------------------------------------------------------------------------
create table risks (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  code           text not null check (code ~ '^R[0-9]{2,3}$'),
  title          text not null check (length(trim(title)) >= 3),
  category       text not null,
  cause          text not null default '',
  consequence    text not null default '',
  owner_role     text references roles(key),
  inherent_likelihood int not null check (inherent_likelihood between 1 and 5),
  inherent_impact     int not null check (inherent_impact between 1 and 5),
  controls       text not null default '',
  residual_likelihood int not null check (residual_likelihood between 1 and 5),
  residual_impact     int not null check (residual_impact between 1 and 5),
  -- proposed: from the brief, not yet signed off by R1; retired: kept for history.
  status         text not null default 'approved' check (status in ('proposed', 'approved', 'retired')),
  review_due     date,
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null references users(id),
  unique (client_id, code)
);

create table indicators (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  code           text not null check (code ~ '^K[0-9]{2,3}$'),
  risk_code      text not null,
  name           text not null check (length(trim(name)) >= 3),
  source         text not null,
  unit           text not null default '',
  amber          numeric,               -- null: no amber band, red at once
  red            numeric not null,
  worse_when     text not null check (worse_when in ('higher', 'lower')),
  status         text not null default 'approved' check (status in ('proposed', 'approved', 'retired')),
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null references users(id),
  unique (client_id, code),
  foreign key (client_id, risk_code) references risks (client_id, code)
);

alter table risks      enable row level security;
alter table risks      force row level security;
alter table indicators enable row level security;
alter table indicators force row level security;
create policy tenant_isolation on risks      using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on indicators using (client_id = app_client_id()) with check (client_id = app_client_id());

grant select, insert, update on risks, indicators to dexcentral_app;
