-- 103_circulars.sql
-- Safety circulars reach the ships. A circular is an office form (starter key
-- safety-circular); when its last approver closes it, one row per ship is made
-- here. The row lets that ship read the circular and holds the Master's
-- signature that it was read on board. See src/modules/forms/circulars.ts.
create table circular_receipts (
  client_id        uuid not null references clients(id),
  record_id        uuid not null references form_records(id),
  vessel_id        uuid not null references vessels(id),
  sent_at          timestamptz not null default now(),
  acknowledged_at  timestamptz,
  acknowledged_by  uuid references users(id),
  primary key (record_id, vessel_id),
  check ((acknowledged_at is null) = (acknowledged_by is null))
);
create index circular_receipts_waiting_idx on circular_receipts (client_id, vessel_id) where acknowledged_at is null;

alter table circular_receipts enable row level security;
alter table circular_receipts force row level security;
create policy tenant_isolation on circular_receipts using (client_id = app_client_id()) with check (client_id = app_client_id());
grant select, insert, update on circular_receipts to dexcentral_app;

alter table form_record_events drop constraint form_record_events_action_check;
alter table form_record_events add constraint form_record_events_action_check check (action in
  ('created', 'saved', 'submitted', 'accepted', 'returned', 'closed', 'commented', 'forwarded', 'raised', 'voided',
   'sent', 'acknowledged'));
