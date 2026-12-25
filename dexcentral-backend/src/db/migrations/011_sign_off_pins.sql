-- ---------------------------------------------------------------------------
-- 011: The personal sign-off PIN, used to sign for something in person, also on
-- somebody else's computer (first use: permits to work, see modules/onboard).
--
-- Only a bcrypt hash is kept. That slows down guessing but cannot protect six
-- digits for long if the table leaks, so the lock after five mistakes is the real
-- protection. It counts for the person whose PIN it is, whoever is signed in.
--
-- changed_at: the ship's devices will drop an older copy of the PIN by this time
-- (offline signing, January).
-- ---------------------------------------------------------------------------
create table sign_off_pins (
  user_id       uuid primary key references users(id),
  client_id     uuid not null references clients(id),
  pin_hash      text not null,
  changed_at    timestamptz not null default now(),
  failed        int not null default 0,
  locked_until  timestamptz
);
alter table sign_off_pins enable row level security;
alter table sign_off_pins force row level security;
create policy tenant_isolation on sign_off_pins using (client_id = app_client_id()) with check (client_id = app_client_id());
grant select, insert, update on sign_off_pins to dexcentral_app;
