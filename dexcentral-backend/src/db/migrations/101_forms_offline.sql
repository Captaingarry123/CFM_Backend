-- Forms filled in offline on board.
-- filled_at: when the author last saved or submitted, by the device clock when
--   the write came through the offline outbox, otherwise the server clock.
-- clock_suspect: some write on this record came from a device clock more than
--   five minutes ahead of the server. Shown to reviewers and the DPA.
-- device_time on each event: the device clock for that step, as sent;
--   occurred_at stays the server's received time. device_ahead_seconds is set
--   when that clock was ahead beyond the tolerance.
alter table form_records add column filled_at timestamptz;
update form_records set filled_at = coalesce(submitted_at, updated_at, created_at);
alter table form_records add column clock_suspect boolean not null default false;
alter table form_record_events add column device_time timestamptz;
alter table form_record_events add column device_ahead_seconds integer;
