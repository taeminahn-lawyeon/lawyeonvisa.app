-- A device row grants a new session. A legacy row records sign-out for a short,
-- previously issued credential until its own expiry. Neither key is a bearer token.
create table lawyeon_messenger.device_sessions (
  session_key text primary key check (session_key ~ '^(device|legacy):[A-Za-z0-9_-]{43}$'),
  staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '720 hours'),
  check (expires_at <= issued_at + interval '720 hours')
);
create index device_sessions_staff_expiry on lawyeon_messenger.device_sessions(staff_id,expires_at);
alter table lawyeon_messenger.device_sessions enable row level security;
revoke all on lawyeon_messenger.device_sessions from public, anon, authenticated, service_role, lawyeon_messenger_runtime;
grant select, delete, insert (session_key,staff_id,expires_at)
  on lawyeon_messenger.device_sessions to lawyeon_messenger_runtime;
create policy device_sessions_own on lawyeon_messenger.device_sessions
  for all to lawyeon_messenger_runtime
  using (staff_id = (select lawyeon_messenger.actor()))
  with check (staff_id = (select lawyeon_messenger.actor()));

-- Recording the account generation at sign-in also invalidates sessions that are
-- being issued concurrently with a change of identity or a removal of access.
alter table lawyeon_messenger.staff add column device_session_epoch uuid;
create function lawyeon_messenger.invalidate_device_sessions()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  new.device_session_epoch := gen_random_uuid();
  return new;
end;
$$;
revoke all on function lawyeon_messenger.invalidate_device_sessions()
  from public, anon, authenticated, service_role, lawyeon_messenger_runtime;
create trigger invalidate_device_sessions
  before update of enabled,google_subject,email on lawyeon_messenger.staff
  for each row when (
    (old.enabled and not new.enabled) or (old.google_subject is not null and old.google_subject is distinct from new.google_subject)
    or old.email is distinct from new.email
  ) execute function lawyeon_messenger.invalidate_device_sessions();
