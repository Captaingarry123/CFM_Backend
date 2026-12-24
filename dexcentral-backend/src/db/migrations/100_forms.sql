-- 100_forms.sql
-- Forms hub: the client's form templates (their own SMS forms plus the starter
-- library), every saved form as a record, and each record's history from
-- opening to closing. See src/modules/forms/README.md.
--
-- Numbered 100+ so it never collides with the core's 003-099 (crew, threads,
-- work items), whatever order branches merge in.

-- ---------------------------------------------------------------------------
-- Templates. A template is one form in the client's catalogue. Its content
-- (fields, who fills, who reviews) lives in versions, because SMS forms are
-- controlled documents (ISM Code section 11): a change makes a new version
-- with an approver and a reason, and an old record keeps the version it was
-- filled on.
--
-- side = 'vessel': filled on board, department_code is always VSL and
--                  category groups it (Environment, Engine, Safety...).
-- side = 'office': filled ashore, department_code is the shore department.
-- code is the TYPE part of the reference number (e.g. GHR in
-- NORD-CO-GHR-27-0012), unique per client and department.
-- ---------------------------------------------------------------------------
create table form_templates (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  department_code  text not null references departments(code),
  side             text not null check (side in ('vessel', 'office')),
  category         text not null check (length(trim(category)) > 0),
  code             text not null check (code ~ '^[A-Z0-9]{2,4}$'),
  title            text not null check (length(trim(title)) >= 3),
  basis            text not null check (basis in ('format', 'required', 'sms')),
  legal_reference  text,
  starter_key      text,             -- set when installed from the starter library
  status           text not null default 'active' check (status in ('active', 'retired')),
  created_at       timestamptz not null default now(),
  created_by       uuid references users(id),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references users(id),
  check ((side = 'vessel') = (department_code = 'VSL')),
  constraint form_templates_code_unique unique (client_id, department_code, code)
);
create unique index form_templates_starter_unique on form_templates (client_id, starter_key) where starter_key is not null;

create table form_template_versions (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  template_id    uuid not null references form_templates(id),
  version        int  not null check (version >= 1),
  fields         jsonb not null,   -- [{key, label, type, required, options, section, help}]
  filled_by      text[] not null check (cardinality(filled_by) > 0),  -- role keys allowed to start it
  review_chain   text[] not null default '{}',                        -- role keys, in order
  change_reason  text,
  approved_by    uuid references users(id),
  approved_at    timestamptz not null default now(),
  unique (template_id, version)
);

-- ---------------------------------------------------------------------------
-- Records: one saved form. A draft has no reference number; it gets one on
-- first submit, inside the same transaction.
--
-- waiting_step indexes review_chain of the version; waiting_role is the role
-- that must act next (null when nobody has to: draft, returned, closed, void).
-- Nothing is deleted: a wrong record is voided with a reason.
-- ---------------------------------------------------------------------------
create table form_records (
  id                     uuid primary key default gen_random_uuid(),
  client_id              uuid not null references clients(id),
  template_id            uuid not null references form_templates(id),
  template_version_id    uuid not null references form_template_versions(id),
  reference              text,
  vessel_id              uuid references vessels(id),
  status                 text not null default 'draft'
                           check (status in ('draft', 'submitted', 'under_review', 'returned', 'closed', 'void')),
  "values"               jsonb not null default '{}',
  waiting_step           int,
  waiting_role           text references roles(key),
  raised_from_record_id  uuid references form_records(id),
  created_at             timestamptz not null default now(),
  created_by             uuid not null references users(id),
  created_role           text not null references roles(key),
  updated_at             timestamptz not null default now(),
  submitted_at           timestamptz,
  closed_at              timestamptz,
  closed_by              uuid references users(id),
  void_reason            text,
  constraint form_records_reference_unique unique (client_id, reference),
  check (status in ('draft', 'void') or reference is not null),
  check (status <> 'void' or (void_reason is not null and length(trim(void_reason)) > 0))
);
create index form_records_list_idx on form_records (client_id, template_id, created_at desc);
create index form_records_vessel_idx on form_records (client_id, vessel_id, created_at desc);
create index form_records_waiting_idx on form_records (client_id, waiting_role) where waiting_role is not null;

-- ---------------------------------------------------------------------------
-- History thread of a record, oldest first: who did what, as which role, with
-- the comment they wrote. This is the readable timeline printed on A4; the
-- hash-chained audit_log keeps the field-level before/after for the same steps.
-- Append-only, like the audit log.
-- ---------------------------------------------------------------------------
create table form_record_events (
  id              bigserial primary key,
  client_id       uuid not null references clients(id),
  record_id       uuid not null references form_records(id),
  occurred_at     timestamptz not null default clock_timestamp(),
  actor_user_id   uuid not null references users(id),
  actor_role      text not null,
  action          text not null check (action in
                    ('created', 'saved', 'submitted', 'accepted', 'returned', 'closed',
                     'commented', 'forwarded', 'raised', 'voided')),
  comment         text,
  to_user_id      uuid references users(id),       -- forwarded to
  linked_record_id uuid references form_records(id) -- raised record
);
create index form_record_events_record_idx on form_record_events (client_id, record_id, id);

create trigger form_record_events_no_update before update or delete on form_record_events
  for each row execute function audit_log_reject_change();

-- People a record was forwarded to: they may read it from then on.
create table form_record_participants (
  client_id   uuid not null references clients(id),
  record_id   uuid not null references form_records(id),
  user_id     uuid not null references users(id),
  added_at    timestamptz not null default now(),
  added_by    uuid not null references users(id),
  primary key (record_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Row-level security and grants (same pattern as 001_core.sql).
-- ---------------------------------------------------------------------------
alter table form_templates           enable row level security;
alter table form_templates           force row level security;
alter table form_template_versions   enable row level security;
alter table form_template_versions   force row level security;
alter table form_records             enable row level security;
alter table form_records             force row level security;
alter table form_record_events       enable row level security;
alter table form_record_events       force row level security;
alter table form_record_participants enable row level security;
alter table form_record_participants force row level security;

create policy tenant_isolation on form_templates           using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on form_template_versions   using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on form_records             using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on form_record_events       using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on form_record_participants using (client_id = app_client_id()) with check (client_id = app_client_id());

grant select, insert, update on form_templates, form_records, form_record_participants to dexcentral_app;
-- Versions and history are never changed once written.
grant select, insert on form_template_versions, form_record_events to dexcentral_app;
grant usage on sequence form_record_events_id_seq to dexcentral_app;
