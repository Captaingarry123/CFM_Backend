-- 001_core.sql
-- Core of the platform: clients, departments, roles, users with access dates,
-- vessels, teams, vessel portfolios with leave cover, an append-only audit trail
-- and transaction reference numbers.
--
-- Why these choices are made here and not in application code:
--   * Tenant and vessel isolation is enforced with PostgreSQL row-level security
--     (RLS). A query that forgets a filter returns nothing, instead of another
--     client's data. See docs/adr/0002-row-level-security.md.
--   * The audit trail is append-only and hash-chained by the database itself, so
--     no application bug can edit or delete history. See docs/adr/0003-audit-trail.md.
--
-- The app connects as dexcentral_app, which is NOT the table owner and cannot
-- bypass RLS. Migrations run as the owner.

create extension if not exists pgcrypto;
create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Request context helpers. The API sets these at the start of every
-- transaction (see src/db/context.ts). Empty means "not set" and matches nothing.
-- ---------------------------------------------------------------------------
create or replace function app_client_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.client_id', true), '')::uuid
$$;

create or replace function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Clients. In production each client has its own AWS account and database, so
-- this table has one row there. It still exists (and every table carries
-- client_id) so that a pooled tier for small clients and shared staging work
-- with the same code, and so isolation is tested on every change.
-- ---------------------------------------------------------------------------
create table clients (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[A-Z0-9]{2,10}$'),
  name        text not null,
  time_zone   text not null default 'UTC',  -- office time zone, used for daily reports
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Departments and roles: fixed reference data taken from the frontend
-- (src/constants/dexCentralDepartments.js, technicalRoleLogins.js and the
-- vessel rank portals). Roles are chosen from this list in the admin panel,
-- never typed as free text.
-- ---------------------------------------------------------------------------
create table departments (
  code  text primary key check (code ~ '^[A-Z]{3}$'),
  name  text not null
);

insert into departments (code, name) values
  ('ADM', 'Administration'),
  ('CRW', 'HR & Crewing'),
  ('TEC', 'Technical'),
  ('QHS', 'QHSE'),
  ('FIN', 'Finance'),
  ('PUR', 'Purchasing'),
  ('WHS', 'Warehouse'),
  ('VSL', 'Vessel (shipboard)'),
  ('EXT', 'External partners');

-- Assignment areas: the responsibilities a vessel is split by. Each vessel has
-- exactly one owner per area at any moment (e.g. one crewing officer, one
-- technical superintendent, one marine superintendent, one safety superintendent).
-- Areas are finer than departments because Technical has both technical and
-- marine/operations owners for the same vessel, and QHSE has safety and vetting.
create table assignment_areas (
  code             text primary key check (code ~ '^[A-Z]{3}$'),
  department_code  text not null references departments(code),
  name             text not null
);

insert into assignment_areas (code, department_code, name) values
  ('CRW', 'CRW', 'Crewing'),
  ('TEC', 'TEC', 'Technical'),
  ('MAR', 'TEC', 'Marine & operations'),
  ('QHS', 'QHS', 'Safety'),
  ('VET', 'QHS', 'Vetting & PSC'),
  ('PUR', 'PUR', 'Purchasing'),
  ('FIN', 'FIN', 'Accounts & DA'),
  ('WHS', 'WHS', 'Warehouse dispatch');

-- scope decides which vessels a role sees:
--   fleet       all vessels of the client
--   portfolio   only vessels assigned to the person (or covered by them)
--   own_vessel  shipboard: only the vessel of their active contract
create table roles (
  key              text primary key,
  department_code  text not null references departments(code),
  name             text not null,
  level            int  not null check (level between 1 and 9),  -- 1 = most senior
  reports_to       text references roles(key),
  scope            text not null check (scope in ('fleet', 'portfolio', 'own_vessel')),
  rank_code        text,                                         -- shipboard only, used in references
  is_client_admin  boolean not null default false,
  assignment_area  text references assignment_areas(code)        -- portfolio roles: the area they own vessels in
);

insert into roles (key, department_code, name, level, reports_to, scope, rank_code, is_client_admin) values
  ('client-admin',            'ADM', 'Client Administrator',            1, null,                    'fleet',     null, true),
  ('md-director',             'CRW', 'MD / Director',                   1, null,                    'fleet',     null, false),
  ('fleet-director',          'CRW', 'Fleet Director',                  2, 'md-director',           'fleet',     null, false),
  ('hr-director',             'CRW', 'HR Director',                     2, 'md-director',           'fleet',     null, false),
  ('crewing-manager',         'CRW', 'Crewing Manager',                 3, 'fleet-director',        'fleet',     null, false),
  ('crew-supt',               'CRW', 'Crew Superintendent',             4, 'crewing-manager',       'portfolio', null, false),
  ('crewing-officer',         'CRW', 'Crewing Officer',                 5, 'crew-supt',             'portfolio', null, false),
  ('crewing-asst',            'CRW', 'Crewing Assistant',               6, 'crewing-officer',       'portfolio', null, false),
  ('tech-director',           'TEC', 'Technical Director',              2, 'md-director',           'fleet',     null, false),
  ('ops-manager',             'TEC', 'Operations Manager',              3, 'tech-director',         'fleet',     null, false),
  ('assist-technical-manager','TEC', 'Assistant Technical Manager',     4, 'tech-director',         'portfolio', null, false),
  ('tech-superintendent',     'TEC', 'Technical Superintendent',        4, 'tech-director',         'portfolio', null, false),
  ('marine-superintendent',   'TEC', 'Marine Superintendent',           4, 'tech-director',         'portfolio', null, false),
  ('port-captain',            'TEC', 'Port Captain',                    5, 'ops-manager',           'portfolio', null, false),
  ('port-engineer',           'TEC', 'Port Engineer',                   5, 'tech-superintendent',   'portfolio', null, false),
  ('dpa',                     'QHS', 'Designated Person Ashore',        2, 'md-director',           'fleet',     null, false),
  ('qhse-manager',            'QHS', 'QHSE Manager',                    3, 'dpa',                   'fleet',     null, false),
  ('safety-manager',          'QHS', 'Safety Manager',                  3, 'dpa',                   'fleet',     null, false),
  ('safety-supt',             'QHS', 'Safety Superintendent',           4, 'safety-manager',        'portfolio', null, false),
  ('fleet-safety-officer',    'QHS', 'Fleet Safety Officer',            5, 'safety-supt',           'portfolio', null, false),
  ('safety-asst',             'QHS', 'Safety Assistant',                6, 'fleet-safety-officer',  'portfolio', null, false),
  ('vetting-coordinator',     'QHS', 'Vetting Coordinator',             5, 'qhse-manager',          'portfolio', null, false),
  ('psc-coordinator',         'QHS', 'PSC Coordinator',                 5, 'qhse-manager',          'portfolio', null, false),
  ('env-compliance-officer',  'QHS', 'Environment Compliance Officer',  5, 'qhse-manager',          'fleet',     null, false),
  ('finance-director',        'FIN', 'Finance Director',                2, 'md-director',           'fleet',     null, false),
  ('accounts-payable',        'FIN', 'Accounts Payable Manager',        3, 'finance-director',      'fleet',     null, false),
  ('payroll-manager',         'FIN', 'Payroll Manager',                 3, 'finance-director',      'fleet',     null, false),
  ('da-officer',              'FIN', 'DA Officer',                      4, 'finance-director',      'portfolio', null, false),
  ('auditor',                 'FIN', 'Auditor (read-only)',             4, 'finance-director',      'fleet',     null, false),
  ('purchasing-manager',      'PUR', 'Purchasing Manager',              3, 'md-director',           'fleet',     null, false),
  ('approval-authority',      'PUR', 'Approval Authority',              3, 'purchasing-manager',    'fleet',     null, false),
  ('senior-buyer',            'PUR', 'Senior Buyer',                    4, 'purchasing-manager',    'portfolio', null, false),
  ('buyer',                   'PUR', 'Buyer',                           5, 'senior-buyer',          'portfolio', null, false),
  ('vendor-manager',          'PUR', 'Vendor Manager',                  4, 'purchasing-manager',    'fleet',     null, false),
  ('warehouse-manager',       'WHS', 'Warehouse Manager',               3, 'md-director',           'fleet',     null, false),
  ('inventory-controller',    'WHS', 'Inventory Controller',            4, 'warehouse-manager',     'fleet',     null, false),
  ('store-keeper',            'WHS', 'Store Keeper',                    5, 'warehouse-manager',     'fleet',     null, false),
  ('dispatch-coordinator',    'WHS', 'Dispatch Coordinator',            5, 'warehouse-manager',     'portfolio', null, false),
  ('master',                  'VSL', 'Master',                          1, null,                    'own_vessel', 'MA',  false),
  ('chief-officer',           'VSL', 'Chief Officer',                   2, 'master',                'own_vessel', 'CO',  false),
  ('second-officer',          'VSL', 'Second Officer',                  3, 'chief-officer',         'own_vessel', '2O',  false),
  ('third-officer',           'VSL', 'Third Officer',                   4, 'second-officer',        'own_vessel', '3O',  false),
  ('chief-engineer',          'VSL', 'Chief Engineer',                  2, 'master',                'own_vessel', 'CE',  false),
  ('second-engineer',         'VSL', 'Second Engineer',                 3, 'chief-engineer',        'own_vessel', '2E',  false),
  ('third-engineer',          'VSL', 'Third Engineer',                  4, 'second-engineer',       'own_vessel', '3E',  false),
  ('eto',                     'VSL', 'Electro-Technical Officer',       3, 'chief-engineer',        'own_vessel', 'ETO', false),
  ('bosun',                   'VSL', 'Bosun',                           5, 'chief-officer',         'own_vessel', 'BSN', false),
  ('ab-os',                   'VSL', 'AB / OS',                         6, 'bosun',                 'own_vessel', 'AB',  false),
  ('oiler-wiper',             'VSL', 'Oiler / Wiper',                   6, 'second-engineer',       'own_vessel', 'OLR', false),
  ('cook-steward',            'VSL', 'Cook / Steward',                  6, 'master',                'own_vessel', 'CK',  false);

update roles set assignment_area = 'CRW' where key in ('crew-supt', 'crewing-officer', 'crewing-asst');
update roles set assignment_area = 'TEC' where key in ('tech-superintendent', 'assist-technical-manager', 'port-engineer');
update roles set assignment_area = 'MAR' where key in ('marine-superintendent', 'port-captain');
update roles set assignment_area = 'QHS' where key in ('safety-supt', 'fleet-safety-officer', 'safety-asst');
update roles set assignment_area = 'VET' where key in ('vetting-coordinator', 'psc-coordinator');
update roles set assignment_area = 'PUR' where key in ('senior-buyer', 'buyer');
update roles set assignment_area = 'FIN' where key in ('da-officer');
update roles set assignment_area = 'WHS' where key in ('dispatch-coordinator');

-- ---------------------------------------------------------------------------
-- Users (shore staff and admins). Shipboard logins via contract UID come with
-- the crew module; they reuse this table with role scope own_vessel.
-- access_valid_from / access_valid_until: login is refused outside this window
-- and every token expires no later than access_valid_until.
-- ---------------------------------------------------------------------------
create table users (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references clients(id),
  email               text not null check (email = lower(email) and email like '%@%'),
  full_name           text not null check (length(trim(full_name)) >= 2),
  role_key            text not null references roles(key),
  status              text not null default 'active' check (status in ('active', 'suspended')),
  password_hash       text not null,
  access_valid_from   timestamptz not null,
  access_valid_until  timestamptz,
  mfa_enabled         boolean not null default false,
  -- Lockout: after 10 failed logins in a row the account is locked for 15 minutes.
  failed_logins       int not null default 0,
  locked_until        timestamptz,
  created_at          timestamptz not null default now(),
  created_by          uuid references users(id),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references users(id),
  check (access_valid_until is null or access_valid_until > access_valid_from)
);
-- Email is unique across the whole database, not per client: the old system
-- allowed duplicates and logged people into the wrong company.
create unique index users_email_unique on users (email);
create index users_client_idx on users (client_id);

create table sessions (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients(id),
  user_id     uuid not null references users(id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  user_agent  text,
  ip          text
);
create index sessions_user_idx on sessions (user_id) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- Vessels. code is the 4-character code used in reference numbers
-- (e.g. NORD-CE-PMS-27-0153). IMO numbers are globally unique.
-- ---------------------------------------------------------------------------
create table vessels (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references clients(id),
  code         text not null check (code ~ '^[A-Z0-9]{4}$'),
  imo          text not null check (imo ~ '^[0-9]{7}$'),
  name         text not null,
  flag         text,
  vessel_type  text,
  status       text not null default 'active' check (status in ('active', 'laid_up', 'sold')),
  created_at   timestamptz not null default now(),
  created_by   uuid references users(id),
  updated_at   timestamptz not null default now(),
  updated_by   uuid references users(id),
  unique (client_id, code)
);
create unique index vessels_imo_unique on vessels (imo);

-- ---------------------------------------------------------------------------
-- Teams (e.g. "Crewing Team 1", 10 to 20 people under a lead).
-- ---------------------------------------------------------------------------
create table teams (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  department_code  text not null references departments(code),
  name             text not null,
  lead_user_id     uuid references users(id),
  created_at       timestamptz not null default now(),
  unique (client_id, name)
);

create table team_members (
  team_id    uuid not null references teams(id),
  user_id    uuid not null references users(id),
  client_id  uuid not null references clients(id),
  primary key (team_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Vessel portfolios. kind = 'primary' is the normal owner; kind = 'cover' is a
-- colleague covering during leave, with covering_for_user_id set. Both have a
-- validity period, so cover switches on and back off by date with no manual step.
--
-- The exclusion constraint guarantees one primary owner per vessel per
-- area at any moment ("vessels must not mix up"), and one cover.
-- ---------------------------------------------------------------------------
create table vessel_assignments (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references clients(id),
  vessel_id             uuid not null references vessels(id),
  area_code             text not null references assignment_areas(code),
  user_id               uuid not null references users(id),
  kind                  text not null check (kind in ('primary', 'cover')),
  covering_for_user_id  uuid references users(id),
  valid_from            timestamptz not null,
  valid_until           timestamptz,
  reason                text,
  created_at            timestamptz not null default now(),
  created_by            uuid references users(id),
  ended_at              timestamptz,
  ended_by              uuid references users(id),
  end_reason            text,
  check (valid_until is null or valid_until > valid_from),
  check ((kind = 'cover') = (covering_for_user_id is not null)),
  check (kind = 'primary' or (reason is not null and length(trim(reason)) > 0)),
  constraint one_primary_owner_per_vessel_area exclude using gist (
    vessel_id with =,
    area_code with =,
    tstzrange(valid_from, coalesce(valid_until, 'infinity')) with &&
  ) where (kind = 'primary' and ended_at is null),
  constraint one_cover_per_vessel_area exclude using gist (
    vessel_id with =,
    area_code with =,
    tstzrange(valid_from, coalesce(valid_until, 'infinity')) with &&
  ) where (kind = 'cover' and ended_at is null)
);
create index vessel_assignments_user_idx on vessel_assignments (user_id) where ended_at is null;

-- Vessels a user may work on right now: their own primary vessels (unless a
-- cover is currently active for them, i.e. they are on leave) plus vessels
-- they are currently covering.
create or replace function app_active_vessel_ids(p_user uuid) returns setof uuid
language sql stable as $$
  select a.vessel_id
    from vessel_assignments a
   where a.user_id = p_user
     and a.ended_at is null
     and now() >= a.valid_from
     and (a.valid_until is null or now() < a.valid_until)
     and (
       a.kind = 'cover'
       or not exists (
         select 1 from vessel_assignments c
          where c.kind = 'cover'
            and c.ended_at is null
            and c.covering_for_user_id = a.user_id
            and c.vessel_id = a.vessel_id
            and c.area_code = a.area_code
            and now() >= c.valid_from
            and (c.valid_until is null or now() < c.valid_until)
       )
     )
$$;

-- What a portfolio user may see: their active vessels, plus, for a team lead,
-- the active vessels of everyone in the teams they lead.
create or replace function app_visible_vessel_ids(p_user uuid) returns setof uuid
language sql stable as $$
  select app_active_vessel_ids(p_user)
  union
  select app_active_vessel_ids(m.user_id)
    from teams t join team_members m on m.team_id = t.id
   where t.lead_user_id = p_user
$$;

-- ---------------------------------------------------------------------------
-- Audit trail: append-only and hash-chained per client.
--   * UPDATE and DELETE are rejected by a trigger, for every database role.
--   * Each row stores a SHA-256 of the previous row's hash plus its own content,
--     so removing or altering a row breaks the chain (see audit_verify_chain).
--   * occurred_at uses clock_timestamp(): server time, never the browser's.
--   * device_time is kept separately for actions recorded offline on ships.
-- ---------------------------------------------------------------------------
create table audit_log (
  id                  bigserial primary key,
  client_id           uuid not null references clients(id),
  occurred_at         timestamptz not null default clock_timestamp(),
  actor_user_id       uuid references users(id),
  actor_role          text,
  acting_for_user_id  uuid references users(id),   -- set when acting under leave cover
  entity_type         text not null,
  entity_id           text not null,
  entity_ref          text,                         -- human reference number, if any
  action              text not null,
  reason              text,
  before              jsonb,
  after               jsonb,
  request_id          text,
  device_time         timestamptz,
  prev_hash           bytea,
  hash                bytea not null
);
create index audit_log_entity_idx on audit_log (client_id, entity_type, entity_id, id);

create or replace function audit_log_chain() returns trigger
language plpgsql as $$
declare
  v_prev bytea;
begin
  -- Serialise writers per client so the chain has no forks.
  perform pg_advisory_xact_lock(hashtext('audit:' || new.client_id::text));
  select hash into v_prev from audit_log where client_id = new.client_id order by id desc limit 1;
  new.occurred_at := clock_timestamp();
  new.prev_hash := v_prev;
  new.hash := digest(
    coalesce(encode(v_prev, 'hex'), '') || '|' ||
    new.client_id::text || '|' || new.occurred_at::text || '|' ||
    coalesce(new.actor_user_id::text, '') || '|' || coalesce(new.acting_for_user_id::text, '') || '|' ||
    new.entity_type || '|' || new.entity_id || '|' || new.action || '|' ||
    coalesce(new.reason, '') || '|' || coalesce(new.before::text, '') || '|' || coalesce(new.after::text, ''),
    'sha256');
  return new;
end $$;

create trigger audit_log_chain before insert on audit_log
  for each row execute function audit_log_chain();

create or replace function audit_log_reject_change() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op
    using errcode = 'insufficient_privilege';
end $$;

create trigger audit_log_no_update before update or delete on audit_log
  for each row execute function audit_log_reject_change();
-- Statement-level as well, so the attempt fails even when row-level security
-- hides every row (which would otherwise make it a silent no-op).
create trigger audit_log_no_update_stmt before update or delete or truncate on audit_log
  for each statement execute function audit_log_reject_change();

-- Returns the id of the first row whose hash does not match, or null if intact.
create or replace function audit_verify_chain(p_client uuid) returns bigint
language plpgsql stable as $$
declare
  r record;
  v_prev bytea := null;
  v_expected bytea;
begin
  for r in select * from audit_log where client_id = p_client order by id loop
    v_expected := digest(
      coalesce(encode(v_prev, 'hex'), '') || '|' ||
      r.client_id::text || '|' || r.occurred_at::text || '|' ||
      coalesce(r.actor_user_id::text, '') || '|' || coalesce(r.acting_for_user_id::text, '') || '|' ||
      r.entity_type || '|' || r.entity_id || '|' || r.action || '|' ||
      coalesce(r.reason, '') || '|' || coalesce(r.before::text, '') || '|' || coalesce(r.after::text, ''),
      'sha256');
    if r.hash is distinct from v_expected or r.prev_hash is distinct from v_prev then
      return r.id;
    end if;
    v_prev := r.hash;
  end loop;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Reference numbers (e.g. CRW-SON-27-000877). One counter per client, scope
-- (department or vessel code + rank), type and year. Numbers are allocated
-- inside the same transaction as the record, so a rolled-back transaction does
-- not consume a number. Ship devices working offline reserve blocks (later).
-- ---------------------------------------------------------------------------
create table reference_counters (
  client_id   uuid not null references clients(id),
  scope       text not null,
  type_code   text not null,
  year        int  not null,
  last_value  bigint not null default 0,
  primary key (client_id, scope, type_code, year)
);

-- ---------------------------------------------------------------------------
-- Row-level security. FORCE makes it apply to the table owner too.
-- ---------------------------------------------------------------------------
alter table users              enable row level security;
-- users is deliberately NOT forced: the login lookup function below runs as the
-- table owner and must find a user before the client is known. The app role is
-- never the owner, so RLS still applies to every query the app makes.
alter table sessions           enable row level security;
alter table sessions           force row level security;
alter table vessels            enable row level security;
alter table vessels            force row level security;
alter table teams              enable row level security;
alter table teams              force row level security;
alter table team_members       enable row level security;
alter table team_members       force row level security;
alter table vessel_assignments enable row level security;
alter table vessel_assignments force row level security;
alter table audit_log          enable row level security;
alter table audit_log          force row level security;
alter table reference_counters enable row level security;
alter table reference_counters force row level security;

create policy tenant_isolation on users              using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on sessions           using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on vessels            using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on teams              using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on team_members       using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on vessel_assignments using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on audit_log          using (client_id = app_client_id()) with check (client_id = app_client_id());
create policy tenant_isolation on reference_counters using (client_id = app_client_id()) with check (client_id = app_client_id());

-- Login has to find a user by email before the client is known. This function
-- runs with the owner's rights, returns only what login needs, and is the only
-- way around RLS. Keep it that small.
create or replace function auth_find_user_for_login(p_email text)
returns table (id uuid, client_id uuid, password_hash text, locked boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.client_id, u.password_hash, coalesce(u.locked_until > now(), false)
    from users u where u.email = lower(p_email)
$$;

-- Count a failed login; lock for 15 minutes at 10 in a row. Works by email so
-- it also runs before the client is known. Unknown emails do nothing.
create or replace function auth_record_failed_login(p_email text) returns void
language sql volatile security definer set search_path = public as $$
  update users set
    failed_logins = failed_logins + 1,
    locked_until = case when failed_logins + 1 >= 10 then now() + interval '15 minutes' else locked_until end
   where email = lower(p_email)
$$;
