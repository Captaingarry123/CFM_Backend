-- ---------------------------------------------------------------------------
-- 007: Reporting to management (department reports, spending requests, off-hire).
--
-- reader_roles: roles that may read a record without ever owning a step of it,
-- e.g. the Fleet Director reading the Technical Director's accepted report. Until
-- now only the people who acted on a record could see it, so a published risk
-- report never reached the Managing Director it was published to.
--
-- dedupe_key: one report per sender and period, enforced here because two browser
-- tabs can send at the same moment. A rejected or withdrawn report frees the key.
-- ---------------------------------------------------------------------------

alter table workflow_records add column reader_roles text[] not null default '{}';
alter table workflow_records add column dedupe_key text;

create index workflow_records_readers_idx on workflow_records using gin (reader_roles);
create unique index one_report_per_period on workflow_records (client_id, dedupe_key)
  where dedupe_key is not null and status in ('open', 'done');
