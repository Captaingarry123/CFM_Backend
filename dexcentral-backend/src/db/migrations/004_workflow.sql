-- ---------------------------------------------------------------------------
-- 004: Risk & Compliance department, and the shared workflow engine.
--
-- WHY one engine for every department: the Risk & Compliance brief (24 Dec 2026)
-- needs the same few workflows in every portal (risk actions, gift declarations,
-- sanctions screening, data protection, bank-detail checks). One table and one
-- set of rules means one Live Inbox, one history and one place where
-- "nobody decides their own request" is enforced.
-- Department modules (purchasing, crew, technical, operations) start these
-- workflows and read their outcome; they never change them directly.
-- ---------------------------------------------------------------------------

insert into departments (code, name) values ('RSK', 'Risk & Compliance');

-- Roles that may READ every department's records. They change other
-- departments' data only through workflow decisions, never by editing.
alter table roles add column reads_all_departments boolean not null default false;

insert into roles (key, department_code, name, level, reports_to, scope, rank_code, is_client_admin, reads_all_departments) values
  ('risk-compliance-manager', 'RSK', 'Risk & Compliance Manager', 2, 'md-director',             'fleet', null, false, true),
  ('risk-analyst',            'RSK', 'Risk Analyst',              3, 'risk-compliance-manager', 'fleet', null, false, true),
  ('compliance-officer',      'RSK', 'Compliance Officer',        3, 'risk-compliance-manager', 'fleet', null, false, true);

-- Approval limits are the client's own policy (Ganesh, 24 Dec: "all budget we have
-- to set their own"). Nothing in code holds a limit. A missing rule means the
-- strictest path: every item goes to the approver.
create table approval_rules (
  client_id      uuid not null references clients(id),
  rule_key       text not null check (rule_key ~ '^[a-z][a-z0-9-]{1,40}$'),
  limit_amount   numeric(14,2) check (limit_amount is null or limit_amount >= 0),
  currency       text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  approver_role  text references roles(key),
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null references users(id),
  primary key (client_id, rule_key)
);

create table workflow_records (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  ref            text not null,
  workflow       text not null check (workflow ~ '^[A-Z]{2,4}$'),
  step           text not null,
  status         text not null default 'open' check (status in ('open', 'done', 'rejected', 'cancelled')),
  outcome        text,
  title          text not null check (length(trim(title)) >= 3),
  vessel_id      uuid references vessels(id),
  raised_by      uuid not null references users(id),
  -- The step is owned by everyone holding owner_role, unless owner_user_id names one person.
  owner_role     text references roles(key),
  owner_user_id  uuid references users(id),
  due_at         timestamptz,
  -- People who must never decide this record (requester, the person who manages
  -- the vendor or crew member, the person who made a declaration).
  excluded_deciders uuid[] not null default '{}',
  data           jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (client_id, ref),
  check ((status = 'open') = (owner_role is not null))
);
create index workflow_records_inbox_idx on workflow_records (client_id, owner_role) where status = 'open';
create index workflow_records_raised_idx on workflow_records (client_id, raised_by);

-- Every step taken, in order. Append-only: the app role has no UPDATE or DELETE here.
create table workflow_events (
  id          bigint generated always as identity primary key,
  client_id   uuid not null references clients(id),
  record_id   uuid not null references workflow_records(id),
  from_step   text,
  to_step     text,
  action      text not null,
  by_user     uuid not null references users(id),
  by_role     text not null,
  note        text,
  -- The structured answers of the step's form (assessment, call-back contact, new date...).
  answers     jsonb not null default '{}'::jsonb,
  evidence    jsonb not null default '[]'::jsonb,
  at          timestamptz not null default now()
);
create index workflow_events_record_idx on workflow_events (record_id, id);

alter table approval_rules   enable row level security;
alter table approval_rules   force row level security;
alter table workflow_records enable row level security;
alter table workflow_records force row level security;
alter table workflow_events  enable row level security;
alter table workflow_events  force row level security;
create policy tenant_isolation on approval_rules   using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on workflow_records using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on workflow_events  using (client_id = app_client_id()) with check (client_id = app_client_id());

grant select, insert, update on approval_rules, workflow_records to dexcentral_app;
grant select, insert on workflow_events to dexcentral_app;
