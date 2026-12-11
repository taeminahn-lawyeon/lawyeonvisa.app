-- One row per staff member. Keep the latest contact when the active lease expires.
-- An explicit away setting clears this row via team_profile_save. No session history.
alter table lawyeon_messenger.team_availability add column last_active_at timestamptz;

create or replace function lawyeon_messenger.team_presence_heartbeat(p_zone text) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.profile_directory_actor();
begin
  if p_zone is not null and (length(p_zone)>80 or p_zone !~ '^[A-Za-z0-9_+/.-]+$') then
    raise exception using errcode='22023',message='Invalid time zone';
  end if;
  if p_zone is not null and not exists(select 1 from lawyeon_messenger.team_profiles where staff_id=me and time_zone=p_zone) then
    if not exists(select 1 from pg_catalog.pg_timezone_names where name=p_zone) then
      raise exception using errcode='22023',message='Unsupported time zone';
    end if;
    insert into lawyeon_messenger.team_profiles(staff_id,time_zone) values(me,p_zone)
    on conflict(staff_id) do update set time_zone=excluded.time_zone;
  end if;
  if exists(select 1 from lawyeon_messenger.team_profiles where staff_id=me and away) then
    delete from lawyeon_messenger.team_availability where staff_id=me;
  else
    insert into lawyeon_messenger.team_availability as a(staff_id,active_until,last_active_at)
      values(me,now()+interval '95 seconds',now())
    on conflict(staff_id) do update set active_until=excluded.active_until,last_active_at=excluded.last_active_at
      where a.active_until<excluded.active_until;
  end if;
end;
$$;

-- Retain the original directory authorization and grants. Return only the precision
-- used by the DM list, never a timestamp. Older clients ignore the additional keys.
create or replace function lawyeon_messenger.team_directory_profiles() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.profile_directory_actor(); can_edit boolean:=lawyeon_messenger.navigation_admin(); result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'title',coalesce(p.title,''),
    'emoji',case when p.status_until is null or p.status_until>now() then coalesce(p.status_emoji,'') else '' end,
    'status',case when p.status_until is null or p.status_until>now() then coalesce(p.status_text,'') else '' end,
    'presence',case when coalesce(p.away,false) then 'away' when a.active_until>now() then 'active' else 'inactive' end,
    'local_time',case when p.time_zone is not null then to_char(now() at time zone p.time_zone,'HH24:MI') end)
    || case when m.id<>me and not coalesce(p.away,false) and a.active_until<=now() and a.last_active_at is not null
      then jsonb_build_object('last_active_days',age_kst.days,
        'last_active_minutes',case when age_kst.minutes<60 then age_kst.minutes
          when age_kst.days=0 then (age_kst.minutes/60)*60 end)
      else '{}'::jsonb end
    || case when m.id=me then jsonb_build_object('self',true) else '{}'::jsonb end
    || case when can_edit then jsonb_build_object('revision',coalesce(p.revision,0),'away',coalesce(p.away,false),
      'status_until',case when p.status_until>now() then p.status_until end) else '{}'::jsonb end order by m.name,m.id),'[]'::jsonb)
  into result from lawyeon_messenger.profile_directory_members() m
  left join lawyeon_messenger.team_profiles p on p.staff_id=m.id left join lawyeon_messenger.team_availability a on a.staff_id=m.id
  cross join lateral (select
    (now() at time zone 'Asia/Seoul')::date - (a.last_active_at at time zone 'Asia/Seoul')::date as days,
    floor(extract(epoch from now()-a.last_active_at)/60)::integer as minutes
  ) age_kst;
  return result;
end;
$$;
