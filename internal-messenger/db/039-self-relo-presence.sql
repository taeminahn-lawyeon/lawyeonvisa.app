-- No worker lease exists. A recent non-delegated Relo post is the bot's activity signal.
create index messages_relo_activity on lawyeon_messenger.messages(created_at desc) include (channel_id,parent_id)
  where actor_id='626f7400-0000-4000-8000-000000000001'::uuid
    and display_author='relo' and deleted_at is null and delegated_by is null;

-- actor() resolves only an enabled, signed-in account. Service authors never submit heartbeats.
create function lawyeon_messenger.presence_actor() returns uuid
language plpgsql stable set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor();
begin
  if me is null or me='626f7400-0000-4000-8000-000000000001'::uuid then
    raise exception using errcode='42501',message='Staff presence unavailable';
  end if;
  return me;
end;
$$;
revoke all on function lawyeon_messenger.presence_actor()
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

create or replace function lawyeon_messenger.team_presence_heartbeat(p_zone text) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.presence_actor();
begin
  if p_zone is not null and (length(p_zone)>80 or p_zone !~ '^[A-Za-z0-9_+/.-]+$') then
    raise exception using errcode='22023',message='Invalid time zone';
  end if;
  if p_zone is not null and exists(select from lawyeon_messenger.profile_directory_members() d where d.id=me)
     and not exists(select from lawyeon_messenger.team_profiles where staff_id=me and time_zone=p_zone) then
    if not exists(select from pg_catalog.pg_timezone_names where name=p_zone) then
      raise exception using errcode='22023',message='Unsupported time zone';
    end if;
    insert into lawyeon_messenger.team_profiles(staff_id,time_zone) values(me,p_zone)
    on conflict(staff_id) do update set time_zone=excluded.time_zone;
  end if;
  if exists(select from lawyeon_messenger.team_profiles where staff_id=me and away) then
    delete from lawyeon_messenger.team_availability where staff_id=me;
  else
    insert into lawyeon_messenger.team_availability as a(staff_id,active_until,last_active_at)
      values(me,now()+interval '95 seconds',now())
    on conflict(staff_id) do update set active_until=excluded.active_until,last_active_at=excluded.last_active_at
      where a.active_until<excluded.active_until;
  end if;
end;
$$;

create or replace function lawyeon_messenger.team_directory_profiles() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.presence_actor();
  bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  can_edit boolean := lawyeon_messenger.navigation_admin();
  result jsonb;
begin
  with directory_members as (
    select d.id,d.name from lawyeon_messenger.profile_directory_members() d
  ), people as (
    select d.id,d.name,true as has_profile from directory_members d
    where exists(select from directory_members where id=me)
    union all
    select s.id,s.display_name,false from lawyeon_messenger.staff s
    where s.id=me and not exists(select from directory_members where id=me)
  ), contacts as (
    select m.id,m.name,m.has_profile,false as service,a.active_until,a.last_active_at
    from people m
    left join lawyeon_messenger.team_availability a on a.staff_id=m.id
    union all
    select b.id,b.display_name,false,true,last_post.created_at+interval '95 seconds',last_post.created_at
    from lawyeon_messenger.staff b
    left join lateral (
      select msg.created_at from lawyeon_messenger.messages msg
      join lawyeon_messenger.channel_members cm on cm.channel_id=msg.channel_id and cm.staff_id=me
      where msg.actor_id=bot and msg.display_author='relo' and msg.deleted_at is null and msg.delegated_by is null
        and (msg.parent_id is null or lawyeon_messenger.live_root(msg.channel_id,msg.parent_id))
      order by msg.created_at desc limit 1
    ) last_post on true
    where b.id=bot and b.enabled
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,
    'presence',case when coalesce(p.away,false) then 'away' when m.active_until>now() then 'active' else 'inactive' end)
    || case when m.has_profile then jsonb_build_object('title',coalesce(p.title,''),
    'emoji',case when p.status_until is null or p.status_until>now() then coalesce(p.status_emoji,'') else '' end,
    'status',case when p.status_until is null or p.status_until>now() then coalesce(p.status_text,'') else '' end,
    'local_time',case when p.time_zone is not null then to_char(now() at time zone p.time_zone,'HH24:MI') end)
      else '{}'::jsonb end
    || case when not coalesce(p.away,false) and m.active_until<=now() and m.last_active_at is not null
      then jsonb_build_object('last_active_days',age_kst.days,
        'last_active_minutes',case when age_kst.minutes<60 then age_kst.minutes
          when age_kst.days=0 then (age_kst.minutes/60)*60 end)
      else '{}'::jsonb end
    || case when m.id=me then jsonb_build_object('self',true) else '{}'::jsonb end
    || case when m.service then jsonb_build_object('service',true)
      when m.has_profile and can_edit then jsonb_build_object('revision',coalesce(p.revision,0),'away',coalesce(p.away,false),
        'status_until',case when p.status_until>now() then p.status_until end) else '{}'::jsonb end
    order by m.name,m.id),'[]'::jsonb)
  into result from contacts m
  left join lawyeon_messenger.team_profiles p on p.staff_id=m.id and not m.service
  cross join lateral (select
    (now() at time zone 'Asia/Seoul')::date - (m.last_active_at at time zone 'Asia/Seoul')::date as days,
    floor(extract(epoch from now()-m.last_active_at)/60)::integer as minutes
  ) age_kst;
  return result;
end;
$$;
