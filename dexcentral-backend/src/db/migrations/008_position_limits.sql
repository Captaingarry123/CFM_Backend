-- ---------------------------------------------------------------------------
-- 008: A spending limit for each approving position.
--
-- One limit for every manager is either so low that the Managing Director of a
-- 700-vessel fleet approves everything, or so high that every manager may spend
-- as much as a director. role_limits holds { "ops-manager": 10000, ... } in the
-- rule's currency. A position that is not in it has no limit of its own, so what
-- it approves goes on to somebody more senior.
-- ---------------------------------------------------------------------------

alter table approval_rules add column role_limits jsonb not null default '{}'
  check (jsonb_typeof(role_limits) = 'object');
