-- ---------------------------------------------------------------------------
-- 010: Uploaded files (reports, certificates, photos), for every portal.
--
-- The content is in the document store (S3, see modules/files/store.ts); this
-- table says what it is, who uploaded it and which record it belongs to. A file
-- is uploaded first and attached to one record when that record is saved.
-- Until then only its uploader can open it; afterwards, whoever may read the record.
--
-- The app may only change the columns in the grant below, and the trigger refuses
-- to move a file that is attached: the evidence of a decision stays where it is.
--
-- scan_status: the result of the virus scan, copied from the document store the
-- first time it is known. A file is only handed out when it is 'clean'.
-- ---------------------------------------------------------------------------
create table files (
  id           uuid primary key,
  client_id    uuid not null references clients(id),
  name         text not null check (length(trim(name)) between 1 and 200),
  media_type   text not null,
  size_bytes   int not null check (size_bytes > 0),
  sha256       text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by  uuid not null references users(id),
  uploaded_at  timestamptz not null default now(),
  scan_status  text not null default 'pending' check (scan_status in ('pending', 'clean', 'blocked', 'unchecked')),
  entity_type  text,             -- 'workflow_record', 'form_record', as in the audit trail
  entity_id    uuid,
  attached_at  timestamptz,
  check ((entity_type is null) = (entity_id is null) and (entity_id is null) = (attached_at is null))
);
create index files_entity_idx on files (entity_type, entity_id) where entity_id is not null;

alter table files enable row level security;
alter table files force row level security;
create policy tenant_isolation on files using (client_id = app_client_id()) with check (client_id = app_client_id());
grant select, insert, update (entity_type, entity_id, attached_at, scan_status) on files to dexcentral_app;

create function files_stay_attached() returns trigger language plpgsql as $$
begin
  if old.entity_id is not null
     and (new.entity_type, new.entity_id, new.attached_at) is distinct from (old.entity_type, old.entity_id, old.attached_at) then
    raise exception 'an attached file cannot be moved';
  end if;
  return new;
end $$;
create trigger files_stay_attached before update on files for each row execute function files_stay_attached();
