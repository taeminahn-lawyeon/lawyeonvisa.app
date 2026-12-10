-- The browser is never given actor_id. Resolve the on-screen identity only
-- for a message in a channel the authenticated account is allowed to read.
begin;
create function lawyeon_messenger.visible_author(requested_channel uuid, requested_message uuid)
returns text language sql stable security definer set search_path = ''
as $$
  select case when m.display_author = 'relo' then 'Relo' else s.display_name end
  from lawyeon_messenger.messages m
  join lawyeon_messenger.staff s on s.id=m.actor_id
  where m.channel_id=requested_channel and m.id=requested_message
    and lawyeon_messenger.is_member(requested_channel,false);
$$;
revoke all on function lawyeon_messenger.visible_author(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function lawyeon_messenger.visible_author(uuid,uuid) to lawyeon_messenger_runtime;
commit;
