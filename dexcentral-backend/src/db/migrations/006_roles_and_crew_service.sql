-- ---------------------------------------------------------------------------
-- 006: Login roles for the new portals, and crew linked to their ship.
--
-- Roles: the six new Finance portals (CFM_Frontend PR 7) and the four new
-- shipboard positions (PR 10). The RBAC portal gets no role of its own: the
-- client admin panel is where users and access are managed now.
--
-- crew_service: one row per period a crew member is on board a vessel, from
-- sign-on to sign-off. It is what links a shipboard login to its ship: a crew
-- member sees, and gets inbox items for, only the vessel they are on board now.
-- ---------------------------------------------------------------------------

insert into roles (key, department_code, name, level, reports_to, scope, rank_code, is_client_admin) values
  ('financial-controller',  'FIN', 'Financial Controller',   3, 'finance-director',     'fleet',      null,  false),
  ('treasury-manager',      'FIN', 'Treasury Manager',       3, 'finance-director',     'fleet',      null,  false),
  ('vessel-accountant',     'FIN', 'Vessel Accountant',      4, 'financial-controller', 'portfolio',  null,  false),
  ('owners-accounts',       'FIN', 'Owners Accounts',        4, 'financial-controller', 'portfolio',  null,  false),
  ('budget-analyst',        'FIN', 'Budget Analyst',         4, 'financial-controller', 'fleet',      null,  false),
  ('accounts-assistant',    'FIN', 'Accounts Assistant',     5, 'financial-controller', 'fleet',      null,  false),
  ('ships-medic',           'VSL', 'Ship''s Medic',          4, 'master',               'own_vessel', 'MED', false),
  ('vessel-safety-officer', 'VSL', 'Vessel Safety Officer',  3, 'master',               'own_vessel', 'VSO', false),
  ('welder',                'VSL', 'Welder',                 6, 'second-engineer',      'own_vessel', 'WLD', false),
  ('fitter',                'VSL', 'Fitter',                 6, 'second-engineer',      'own_vessel', 'FTR', false);

update roles set assignment_area = 'FIN' where key in ('vessel-accountant', 'owners-accounts');

create table crew_service (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  crew_id          uuid not null references crew_members(id),
  vessel_id        uuid not null references vessels(id),
  -- The signed employment agreement this service is under (MLC A2.1: no sign-on without one).
  contract_id      uuid not null references contract_documents(id),
  signed_on_at     timestamptz not null,
  sign_on_port     text,
  signed_off_at    timestamptz,
  sign_off_port    text,
  sign_off_reason  text,
  created_at       timestamptz not null default now(),
  created_by       uuid not null references users(id),
  updated_at       timestamptz not null default now(),
  updated_by       uuid not null references users(id),
  check (signed_off_at is null or signed_off_at > signed_on_at),
  -- A person is on board one vessel at a time.
  constraint one_vessel_at_a_time exclude using gist (
    crew_id with =, tstzrange(signed_on_at, coalesce(signed_off_at, 'infinity'::timestamptz)) with &&
  )
);
create index crew_service_vessel_idx on crew_service (client_id, vessel_id) where signed_off_at is null;

alter table crew_service enable row level security;
alter table crew_service force row level security;
create policy tenant_isolation on crew_service using (client_id = app_client_id()) with check (client_id = app_client_id());
grant select, insert, update on crew_service to dexcentral_app;

-- Shipboard logins: the vessel they are on board now. Shore roles: as before.
create or replace function app_visible_vessel_ids(p_user uuid) returns setof uuid
language sql stable as $$
  select app_active_vessel_ids(p_user)
  union
  select app_active_vessel_ids(m.user_id)
    from teams t join team_members m on m.team_id = t.id
   where t.lead_user_id = p_user
  union
  select s.vessel_id
    from crew_service s join crew_members c on c.id = s.crew_id
   where c.user_id = p_user
     and now() >= s.signed_on_at
     and (s.signed_off_at is null or now() < s.signed_off_at)
$$;
