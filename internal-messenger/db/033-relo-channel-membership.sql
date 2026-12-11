-- Only the reserved, enabled account joins shared rooms. Keep human enrollment,
-- invitations, and the permissions for delegated replies independent.
create or replace function lawyeon_messenger.enroll_relo_channel() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  -- The room may have been deleted in the same transaction.
  insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post)
    select c.id,b.id,true from lawyeon_messenger.channels c
    join lawyeon_messenger.staff b on b.id='626f7400-0000-4000-8000-000000000001'::uuid and b.enabled
    where c.id=new.id and c.kind in ('case','announcement')
    on conflict(channel_id,staff_id) do nothing;
  return null;
end;
$$;
revoke all on function lawyeon_messenger.enroll_relo_channel()
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

-- The case RPC in 025 explicitly adds Relo after creating its channel.
-- Run after that insert so both it and the navigation RPC in 026 are safe.
drop trigger if exists enroll_relo_channel on lawyeon_messenger.channels;
create constraint trigger enroll_relo_channel after insert on lawyeon_messenger.channels
  deferrable initially deferred for each row when (new.kind in ('case','announcement'))
  execute function lawyeon_messenger.enroll_relo_channel();

-- Backfill once, retaining deliberate read-only memberships. Both one-to-one
-- and group conversations use kind='direct' and stay outside this allowlist.
insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post)
  select c.id,b.id,true from lawyeon_messenger.channels c
  join lawyeon_messenger.staff b on b.id='626f7400-0000-4000-8000-000000000001'::uuid and b.enabled
  where c.kind in ('case','announcement')
  on conflict(channel_id,staff_id) do nothing;
