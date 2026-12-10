-- Run only after the first two isolated messenger migrations.
begin;
create function lawyeon_messenger.email_admitted(requested_email text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from lawyeon_messenger.staff
                 where enabled and email = requested_email);
$$;
revoke all on function lawyeon_messenger.email_admitted(text) from public, anon, authenticated, service_role;
grant execute on function lawyeon_messenger.email_admitted(text) to lawyeon_messenger_runtime;
-- For the email flow, staff.google_subject holds the pre-provisioned Supabase Auth
-- user UUID. It remains bound to the separately approved email and staff row.
commit;
