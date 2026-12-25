-- ---------------------------------------------------------------------------
-- 200: planned maintenance (TechDex PMS): a ship's equipment, the running hours of
-- its machines, the maintenance plans and the jobs.
--
-- WHY tables and not forms: a job is not written by anybody. It exists because a plan
-- exists, it becomes overdue by itself, and closing it opens the next one.
--
-- Spare parts, requisitions, certificates and defect reports are NOT here. They are
-- forms, and a job only refers to a requisition or defect report by its reference.
-- ---------------------------------------------------------------------------

-- Only what this ship really has. The classification tree in the portal is a catalogue
-- to choose from; an item of it becomes a row here when the ship first uses it.
create table pms_equipment (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients(id),
  vessel_id   uuid not null references vessels(id),
  code        text not null check (code ~ '^[0-9A-Za-z][0-9A-Za-z./-]{0,29}$'),
  name        text not null check (length(trim(name)) between 2 and 200),
  maker       text,
  model       text,
  serial_no   text,
  uid         text,                             -- the company's own number for it
  iso_tag     text,                             -- category, such as ROT for rotating equipment
  critical    boolean not null default false,   -- ISM Code 10.3: sudden failure may be hazardous
  status      text not null default 'active' check (status in ('active', 'retired')),
  created_at  timestamptz not null default now(),
  created_by  uuid not null references users(id),
  updated_at  timestamptz not null default now(),
  updated_by  uuid not null references users(id)
);
-- The catalogue uses some codes twice, for different items.
create unique index pms_equipment_once on pms_equipment (vessel_id, lower(code), lower(name));

-- One running-hours counter for each machine. A wrong reading is voided, never changed.
-- total_hours goes on when a counter is replaced and starts again from zero, so
-- intervals are always counted in total hours.
create table pms_readings (
  id                bigint generated always as identity primary key,
  client_id         uuid not null references clients(id),
  equipment_id      uuid not null references pms_equipment(id),
  read_on           date not null,
  counter_hours     numeric(9,1) not null check (counter_hours >= 0),
  total_hours       numeric(10,1) not null check (total_hours >= 0),
  counter_replaced  boolean not null default false,
  remarks           text,
  created_at        timestamptz not null default now(),
  created_by        uuid not null references users(id),
  voided_at         timestamptz,
  voided_by         uuid references users(id),
  void_reason       text,
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index pms_readings_latest_idx on pms_readings (equipment_id, id desc) where voided_at is null;

-- Daily readings of a machine other than its running hours.
create table pms_daily_readings (
  id            bigint generated always as identity primary key,
  client_id     uuid not null references clients(id),
  equipment_id  uuid not null references pms_equipment(id),
  read_on       date not null,
  kind          text not null check (kind in ('temperature', 'pressure', 'fuel', 'oil')),
  value         numeric(12,2) not null,
  unit          text not null check (length(trim(unit)) between 1 and 20),
  remarks       text,
  created_at    timestamptz not null default now(),
  created_by    uuid not null references users(id)
);
create index pms_daily_readings_idx on pms_daily_readings (equipment_id, read_on desc, id desc);

create table pms_plans (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references clients(id),
  vessel_id        uuid not null references vessels(id),
  equipment_id     uuid not null references pms_equipment(id),
  task_code        text,
  task             text not null check (length(trim(task)) between 3 and 300),
  procedure        text,
  -- By calendar, by running hours, or both: whichever comes first.
  every_count      int check (every_count between 1 and 1000),
  every_unit       text check (every_unit in ('days', 'months', 'years')),
  every_hours      int check (every_hours between 1 and 200000),
  department       text not null check (department in ('deck', 'engine', 'elec', 'bridge', 'catering', 'shared')),
  role_key         text not null references roles(key),
  priority         text not null check (priority in ('A', 'B', 'C')),
  statutory        boolean not null default false,
  regulation       text,
  est_hours        numeric(6,1) check (est_hours >= 0),
  parts            text,
  last_done_on     date not null,
  last_done_hours  numeric(10,1),
  status           text not null default 'active' check (status in ('active', 'retired')),
  created_at       timestamptz not null default now(),
  created_by       uuid not null references users(id),
  updated_at       timestamptz not null default now(),
  updated_by       uuid not null references users(id),
  check ((every_count is null) = (every_unit is null)),
  check (every_count is not null or every_hours is not null),
  check (every_hours is null or last_done_hours is not null)
);
create index pms_plans_vessel_idx on pms_plans (client_id, vessel_id) where status = 'active';
create index pms_plans_equipment_idx on pms_plans (equipment_id);

create table pms_jobs (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references clients(id),
  vessel_id         uuid not null references vessels(id),
  equipment_id      uuid not null references pms_equipment(id),
  plan_id           uuid references pms_plans(id),      -- null: a corrective job
  ref               text not null,
  title             text not null,
  instructions      text,
  department        text not null check (department in ('deck', 'engine', 'elec', 'bridge', 'catering', 'shared')),
  role_key          text not null references roles(key),
  priority          text not null check (priority in ('A', 'B', 'C')),
  statutory         boolean not null default false,
  regulation        text,
  parts             text,
  due_on            date,
  due_hours         numeric(10,1),
  dry_dock          boolean not null default false,
  -- Overdue, due and scheduled are worked out when read. A stored "overdue" would be wrong the next morning.
  status            text not null default 'open' check (status in ('open', 'awaiting_verification', 'done', 'cancelled')),
  defect_ref        text,
  requisition_ref   text,
  progress_note     text,
  severity          text check (severity in ('critical', 'high', 'medium', 'low')),   -- of a corrective job
  defect_no         text,
  -- As typed at close-out. done_by is the login that sent it.
  crew_name         text,
  crew_no           text,
  -- Its place in the dry dock project: the lane, the day it starts and how long it takes.
  dock_lane         text,
  dock_start        int check (dock_start between 1 and 400),
  dock_days         int check (dock_days between 1 and 400),
  dock_cost         numeric(14,2) check (dock_cost >= 0),
  dock_status       text not null default 'Scoped' check (dock_status in ('Scoped', 'Quoted', 'Approved')),
  returned_note     text,
  postponed_at      timestamptz,
  postponement_id   uuid references workflow_records(id),   -- the last request, open or decided
  verification_id   uuid references workflow_records(id),
  done_on           date,
  done_hours        numeric(10,1),
  done_by           uuid references users(id),
  result            text check (result in ('good', 'remarks', 'defect')),
  findings          text,
  parts_used        text,
  helpers           text,
  on_time           boolean,
  verified_by       uuid references users(id),
  closed_at         timestamptz,
  cancel_reason     text,
  created_at        timestamptz not null default now(),
  created_by        uuid not null references users(id),
  updated_at        timestamptz not null default now(),
  unique (client_id, ref),
  check (due_on is not null or due_hours is not null),
  check (status not in ('awaiting_verification', 'done') or (done_on is not null and done_by is not null and findings is not null)),
  check (status <> 'cancelled' or cancel_reason is not null)
);
create unique index pms_one_open_job_per_plan on pms_jobs (plan_id) where status in ('open', 'awaiting_verification');
create index pms_jobs_open_idx on pms_jobs (client_id, vessel_id) where status in ('open', 'awaiting_verification');
create index pms_jobs_closed_idx on pms_jobs (client_id, vessel_id, closed_at desc) where status in ('done', 'cancelled');
create index pms_jobs_equipment_idx on pms_jobs (equipment_id);

-- What the PMS shows of the ship itself: particulars, class, and the next dry dock.
create table pms_ship (
  vessel_id      uuid primary key references vessels(id),
  client_id      uuid not null references clients(id),
  particulars    jsonb not null default '{}',
  dock_project   text,
  dock_start_on  date,
  dock_days      int check (dock_days between 1 and 400),
  currency       text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  updated_at     timestamptz not null default now(),
  updated_by     uuid not null references users(id)
);

-- The money and the purchase order of a requisition. The requisition itself is a form.
create table pms_purchases (
  requisition_id  uuid primary key references form_records(id),
  client_id       uuid not null references clients(id),
  vessel_id       uuid not null references vessels(id),
  amount          numeric(14,2) check (amount >= 0),
  po_number       text,
  vendor          text,
  eta             date,
  status          text check (status in ('confirmed', 'in transit', 'delivered')),
  updated_at      timestamptz not null default now(),
  updated_by      uuid not null references users(id),
  check (po_number is null or (vendor is not null and status is not null))
);

do $$
declare t text;
begin
  foreach t in array array['pms_equipment', 'pms_readings', 'pms_daily_readings', 'pms_plans', 'pms_jobs', 'pms_ship', 'pms_purchases'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (client_id = app_client_id()) with check (client_id = app_client_id())', t);
  end loop;
end $$;

grant select, insert, update on pms_equipment, pms_plans, pms_jobs, pms_ship, pms_purchases to dexcentral_app;
grant select, insert on pms_daily_readings to dexcentral_app;
grant select, insert, update (voided_at, voided_by, void_reason) on pms_readings to dexcentral_app;
