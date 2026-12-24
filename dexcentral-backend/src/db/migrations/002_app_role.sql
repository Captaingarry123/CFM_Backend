-- 002_app_role.sql
-- The application connects as dexcentral_app. It is not the table owner, so
-- row-level security always applies to it, and it gets no DELETE or TRUNCATE
-- anywhere except team_members (a replaceable list, audited as a whole):
-- records are ended, voided or reversed, never deleted.
-- Its login password is set outside migrations (Secrets Manager in AWS):
--   alter role dexcentral_app login password '...';

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'dexcentral_app') then
    create role dexcentral_app nologin;
  end if;
end $$;

grant usage on schema public to dexcentral_app;

grant select on clients, departments, roles, assignment_areas to dexcentral_app;
grant select, insert, update on users, sessions, vessels, teams, team_members,
  vessel_assignments, reference_counters to dexcentral_app;
-- Team membership is a list that gets replaced; its history is in the audit trail.
grant delete on team_members to dexcentral_app;
-- Audit trail: add and read only.
grant select, insert on audit_log to dexcentral_app;
grant usage on sequence audit_log_id_seq to dexcentral_app;

grant execute on function app_client_id(), app_user_id(), app_active_vessel_ids(uuid), app_visible_vessel_ids(uuid),
  audit_verify_chain(uuid), auth_find_user_for_login(text), auth_record_failed_login(text) to dexcentral_app;
