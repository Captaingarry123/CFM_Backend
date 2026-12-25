-- ---------------------------------------------------------------------------
-- 300: Work on board: permits to work of the fitter and welder, unsafe conditions,
-- gas detectors, gas cylinders, welding stores, medical care and the medicine chest.
-- See src/modules/onboard/README.md.
--
-- People are crew members here, not users: a fire watch or a patient often has no login.
-- ---------------------------------------------------------------------------

-- One permit, unsafe condition, injury notice or consultation.
create table onboard_records (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references clients(id),
  vessel_id       uuid not null references vessels(id),
  ref             text not null,
  kind            text not null check (kind in ('PTW', 'HAZ', 'INJ', 'MED')),
  step            int  not null check (step >= 0),
  status          text not null default 'open' check (status in ('open', 'returned', 'closed', 'rejected')),
  title           text not null,
  data            jsonb not null,
  return_reason   text,
  due_at          timestamptz,
  raised_by_crew  uuid not null references crew_members(id),
  raised_role     text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (client_id, ref)
);
create index onboard_records_vessel_idx on onboard_records (client_id, vessel_id, kind, status);

-- What happened to a record, in words, with the files of that step. Append-only.
create table onboard_events (
  id         bigserial primary key,
  client_id  uuid not null references clients(id),
  record_id  uuid not null references onboard_records(id),
  at         timestamptz not null default clock_timestamp(),
  -- Who did it. by_user is who was signed in: another person when a signer used the Safety Officer's computer.
  by_crew    uuid not null references crew_members(id),
  by_role    text not null,
  by_user    uuid not null references users(id),
  step       int  not null,
  text       text not null,
  files      jsonb not null default '[]'
);
create index onboard_events_record_idx on onboard_events (record_id, id);

-- Things on board that are kept count of or checked. Which columns a kind uses is in stores.ts and medical.ts.
create table onboard_items (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references clients(id),
  vessel_id      uuid not null references vessels(id),
  kind           text not null check (kind in ('detector', 'cylinder', 'consumable', 'medicine')),
  code           text not null check (length(trim(code)) between 1 and 40),
  name           text not null,
  unit           text,
  minimum        numeric(10, 2) check (minimum >= 0),
  quantity       numeric(10, 2) check (quantity >= 0),
  is_controlled  boolean not null default false,
  state          text,
  place          text,
  last_done      date,
  last_result    text check (last_result in ('Pass', 'Fail')),
  retired_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
-- A cylinder that was sent ashore can come back filled, under the same number.
create unique index onboard_items_code_unique on onboard_items (client_id, vessel_id, kind, code) where retired_at is null;

create table onboard_medicine_batches (
  item_id     uuid not null references onboard_items(id),
  client_id   uuid not null references clients(id),
  batch       text not null check (length(trim(batch)) between 1 and 60),
  quantity    numeric(10, 2) not null check (quantity >= 0),
  expires_on  date not null,
  primary key (item_id, batch)
);

-- Logs and registers: calibrations, oven temperatures, stock movements, the controlled
-- drugs register, radio medical advice, inspections, medical certificates. Append-only:
-- a mistake is corrected with a new line, as in a paper register.
create table onboard_entries (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients(id),
  vessel_id   uuid not null references vessels(id),
  kind        text not null check (kind in ('calibration', 'cylinder', 'consumable', 'oven', 'drug', 'medicine', 'radio', 'hygiene', 'certificate')),
  ref         text not null,
  item_id     uuid references onboard_items(id),
  about_crew  uuid references crew_members(id),
  at          timestamptz not null default clock_timestamp(),
  by_crew     uuid not null references crew_members(id),
  by_user     uuid not null references users(id),
  data        jsonb not null,
  unique (client_id, ref)
);
create index onboard_entries_vessel_idx on onboard_entries (client_id, vessel_id, kind, at desc);
create index onboard_entries_crew_idx on onboard_entries (about_crew, at desc) where about_crew is not null;

create trigger onboard_events_no_update before update or delete on onboard_events
  for each row execute function audit_log_reject_change();
create trigger onboard_entries_no_update before update or delete on onboard_entries
  for each row execute function audit_log_reject_change();

do $$
declare t text;
begin
  foreach t in array array['onboard_records', 'onboard_events', 'onboard_items', 'onboard_medicine_batches', 'onboard_entries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I using (client_id = app_client_id()) with check (client_id = app_client_id())', t);
  end loop;
end $$;
grant select, insert, update on onboard_records, onboard_items, onboard_medicine_batches to dexcentral_app;
grant select, insert on onboard_events, onboard_entries to dexcentral_app;
grant usage on sequence onboard_events_id_seq to dexcentral_app;
