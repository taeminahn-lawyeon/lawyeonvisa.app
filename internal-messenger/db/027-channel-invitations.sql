-- Add approved people without updating a case's status or next action.
create function lawyeon_messenger.invite_channel_members(p_channel uuid,p_members uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare
  room lawyeon_messenger.channels%rowtype;
  requested uuid[];
  approved uuid[];
  inserted integer;
begin
  -- The existing settings guard locks the room and verifies its joined, enabled administrator.
  select * into room from lawyeon_messenger.lock_channel_settings(p_channel);
  if room.archived_at is not null or not lawyeon_messenger.is_member(p_channel,true) then
    raise exception using errcode='42501',message='This conversation is read-only';
  end if;
  if coalesce(cardinality(p_members),0) not between 1 and 200 or array_position(p_members,null::uuid) is not null then
    raise exception using errcode='22023',message='Select at least one approved team member';
  end if;
  select array_agg(distinct id order by id) into requested from unnest(p_members) as candidates(id);
  select array_agg(eligible.id order by eligible.id) into approved from (
    select s.id from lawyeon_messenger.staff s where s.id=any(requested) and s.enabled
      and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid order by s.id for share of s
  ) as eligible;
  if approved is distinct from requested then
    raise exception using errcode='22023',message='Select approved team members';
  end if;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
    select room.id,id from unnest(approved) as person(id)
    on conflict (channel_id,staff_id) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;
revoke all on function lawyeon_messenger.invite_channel_members(uuid,uuid[])
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.invite_channel_members(uuid,uuid[]) to lawyeon_messenger_runtime;
