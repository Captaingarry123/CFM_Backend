-- 102_incident_duplicates.sql
-- The same incident is registered once (src/modules/forms/incidents.ts).
-- different_from: reports on the same vessel within a day of this one, which the
-- author said are other incidents. Kept so that nobody is asked twice, e.g. when
-- the report comes back for a correction. The reason is in the record's history.
alter table form_records add column different_from uuid[] not null default '{}';
