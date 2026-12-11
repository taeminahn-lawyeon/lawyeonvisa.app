-- Only the designated staff administrator may write directory profile fields.
-- The availability heartbeat remains bound to the current staff member.
create or replace function lawyeon_messenger.team_directory_profiles() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.profile_directory_actor(); can_edit boolean:=lawyeon_messenger.navigation_admin(); result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'title',coalesce(p.title,''),
    'emoji',case when p.status_until is null or p.status_until>now() then coalesce(p.status_emoji,'') else '' end,
    'status',case when p.status_until is null or p.status_until>now() then coalesce(p.status_text,'') else '' end,
    'presence',case when coalesce(p.away,false) then 'away' when a.active_until>now() then 'active' else 'inactive' end,
    'local_time',case when p.time_zone is not null then to_char(now() at time zone p.time_zone,'HH24:MI') end)
    || case when m.id=me then jsonb_build_object('self',true) else '{}'::jsonb end
    || case when can_edit then jsonb_build_object('revision',coalesce(p.revision,0),'away',coalesce(p.away,false),
      'status_until',case when p.status_until>now() then p.status_until end) else '{}'::jsonb end order by m.name,m.id),'[]'::jsonb)
  into result from lawyeon_messenger.profile_directory_members() m
  left join lawyeon_messenger.team_profiles p on p.staff_id=m.id left join lawyeon_messenger.team_availability a on a.staff_id=m.id;
  return result;
end;
$$;

create function lawyeon_messenger.team_profile_save(p_member uuid,p_title text,p_emoji text,p_status text,p_expiry integer,
  p_away boolean,p_revision integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare old lawyeon_messenger.team_profiles%rowtype;
  new_expiry timestamptz;
begin
  if not lawyeon_messenger.navigation_admin() then
    raise exception using errcode='42501',message='Profile management requires the team administrator';
  end if;
  if not exists (select 1 from lawyeon_messenger.profile_directory_members() d where d.id=p_member) then
    raise exception using errcode='P0002',message='Member unavailable';
  end if;
  if p_title is null or p_emoji is null or p_status is null or p_away is null or p_revision is null or p_revision<0
    or p_expiry is null or p_expiry not in (-1,0,30,60,240,1440,10080) or char_length(p_title)>80 or char_length(p_emoji)>32
    or char_length(p_status)>120 or (p_title||p_emoji||p_status) ~ '[[:cntrl:]]' then
    raise exception using errcode='22023',message='Invalid profile settings';
  end if;
  insert into lawyeon_messenger.team_profiles(staff_id) values(p_member) on conflict(staff_id) do nothing;
  select * into old from lawyeon_messenger.team_profiles where staff_id=p_member for update;
  if old.revision<>p_revision then raise exception using errcode='23505',message='Profile changed in another tab'; end if;
  new_expiry:=case when (btrim(p_emoji)='' and btrim(p_status)='') or p_expiry=0 then null
    when p_expiry=-1 and old.status_until<=now() and
      (btrim(p_status),btrim(p_emoji)) is distinct from (old.status_text,old.status_emoji) then null
    when p_expiry=-1 then old.status_until else now()+p_expiry*interval '1 minute' end;
  update lawyeon_messenger.team_profiles set title=btrim(p_title),status_emoji=btrim(p_emoji),status_text=btrim(p_status),
    status_until=new_expiry,away=p_away,revision=revision+1 where staff_id=p_member;
  if p_away then delete from lawyeon_messenger.team_availability where staff_id=p_member; end if;
  return jsonb_build_object('revision',old.revision+1);
end;
$$;

revoke all on function lawyeon_messenger.team_profile_save(uuid,text,text,text,integer,boolean,integer)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.team_profile_save(uuid,text,text,text,integer,boolean,integer)
  to lawyeon_messenger_runtime;

-- Retire the old self-service entry point, including for clients predating this release.
create or replace function lawyeon_messenger.team_profile_save(p_title text,p_emoji text,p_status text,p_expiry integer,
  p_away boolean,p_revision integer) returns jsonb
language sql security invoker set search_path='' as $$
  select lawyeon_messenger.team_profile_save(lawyeon_messenger.actor(),p_title,p_emoji,p_status,p_expiry,p_away,p_revision)
$$;
revoke all on function lawyeon_messenger.team_profile_save(text,text,text,integer,boolean,integer)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
