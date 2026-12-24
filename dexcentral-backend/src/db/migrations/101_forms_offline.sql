-- Forms filled in offline on board.
-- filled_at: when the author last saved or submitted, by the device clock when
--   the write came through the offline outbox, otherwise the server clock.
-- device_time on each event: the device clock for that step; occurred_at stays
--   the server's received time.
alter table form_records add column filled_at timestamptz;
update form_records set filled_at = coalesce(submitted_at, updated_at, created_at);
alter table form_record_events add column device_time timestamptz;
