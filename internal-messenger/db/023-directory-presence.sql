-- Current staff profile and a single short-lived availability lease. No activity log or last-seen field is exposed.
create table lawyeon_messenger.team_profiles (
  staff_id uuid primary key references lawyeon_messenger.staff(id) on delete cascade,
  title text not null default '' check (char_length(title)<=80),
  status_emoji text not null default '' check (char_length(status_emoji)<=32),
  status_text text not null default '' check (char_length(status_text)<=120),
  status_until timestamptz,
  away boolean not null default false,
  time_zone text,
  revision integer not null default 0 check(revision>=0)
);
create table lawyeon_messenger.team_availability (
  staff_id uuid primary key references lawyeon_messenger.staff(id) on delete cascade,
  active_until timestamptz not null
);
alter table lawyeon_messenger.team_profiles enable row level security;
alter table lawyeon_messenger.team_availability enable row level security;
revoke all on lawyeon_messenger.team_profiles,lawyeon_messenger.team_availability
  from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;

create function lawyeon_messenger.profile_directory_members() returns table(id uuid,name text)
language sql stable security definer set search_path='' as $$
  select d.id,d.name from lawyeon_messenger.directory() d join lawyeon_messenger.staff s on s.id=d.id
   where lower(s.email) in ('taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com')
$$;

create function lawyeon_messenger.profile_directory_actor() returns uuid
language plpgsql stable security definer set search_path='' as $$
declare me uuid := lawyeon_messenger.actor();
begin
  if me is null or not exists(select 1 from lawyeon_messenger.profile_directory_members() m where m.id=me) then
    raise exception using errcode='42501',message='Staff directory unavailable';
  end if;
  return me;
end;
$$;

create function lawyeon_messenger.team_directory_profiles() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.profile_directory_actor(); result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'title',coalesce(p.title,''),
    'emoji',case when p.status_until is null or p.status_until>now() then coalesce(p.status_emoji,'') else '' end,
    'status',case when p.status_until is null or p.status_until>now() then coalesce(p.status_text,'') else '' end,
    'presence',case when coalesce(p.away,false) then 'away' when a.active_until>now() then 'active' else 'inactive' end,
    'local_time',case when p.time_zone is not null then to_char(now() at time zone p.time_zone,'HH24:MI') end)
    || case when m.id=me then jsonb_build_object('self',true,'revision',coalesce(p.revision,0),'away',coalesce(p.away,false),
      'status_until',case when p.status_until>now() then p.status_until end) else '{}'::jsonb end order by m.name,m.id),'[]'::jsonb)
  into result from lawyeon_messenger.profile_directory_members() m
  left join lawyeon_messenger.team_profiles p on p.staff_id=m.id left join lawyeon_messenger.team_availability a on a.staff_id=m.id;
  return result;
end;
$$;

create function lawyeon_messenger.team_presence_heartbeat(p_zone text) returns void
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
  delete from lawyeon_messenger.team_availability where active_until<=now();
  if exists(select 1 from lawyeon_messenger.team_profiles where staff_id=me and away) then
    delete from lawyeon_messenger.team_availability where staff_id=me;
  else
    insert into lawyeon_messenger.team_availability(staff_id,active_until) values(me,now()+interval '95 seconds')
    on conflict(staff_id) do update set active_until=excluded.active_until;
  end if;
end;
$$;

create function lawyeon_messenger.team_profile_save(p_title text,p_emoji text,p_status text,p_expiry integer,
  p_away boolean,p_revision integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.profile_directory_actor(); old lawyeon_messenger.team_profiles%rowtype;
  new_expiry timestamptz;
begin
  if p_title is null or p_emoji is null or p_status is null or p_away is null or p_revision is null or p_revision<0
    or p_expiry is null or p_expiry not in (-1,0,30,60,240,1440,10080) or char_length(p_title)>80 or char_length(p_emoji)>32
    or char_length(p_status)>120 or (p_title||p_emoji||p_status) ~ '[[:cntrl:]]' then
    raise exception using errcode='22023',message='Invalid profile settings';
  end if;
  insert into lawyeon_messenger.team_profiles(staff_id) values(me) on conflict(staff_id) do nothing;
  select * into old from lawyeon_messenger.team_profiles where staff_id=me for update;
  if old.revision<>p_revision then raise exception using errcode='23505',message='Profile changed in another tab'; end if;
  new_expiry:=case when (btrim(p_emoji)='' and btrim(p_status)='') or p_expiry=0 then null
    when p_expiry=-1 and old.status_until<=now() and
      (btrim(p_status),btrim(p_emoji)) is distinct from (old.status_text,old.status_emoji) then null
    when p_expiry=-1 then old.status_until else now()+p_expiry*interval '1 minute' end;
  update lawyeon_messenger.team_profiles set title=btrim(p_title),status_emoji=btrim(p_emoji),status_text=btrim(p_status),
    status_until=new_expiry,away=p_away,revision=revision+1 where staff_id=me;
  if p_away then delete from lawyeon_messenger.team_availability where staff_id=me; end if;
  return jsonb_build_object('revision',old.revision+1);
end;
$$;
revoke all on function lawyeon_messenger.profile_directory_members(),lawyeon_messenger.profile_directory_actor(),
  lawyeon_messenger.team_directory_profiles(),lawyeon_messenger.team_presence_heartbeat(text),
  lawyeon_messenger.team_profile_save(text,text,text,integer,boolean,integer)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.team_directory_profiles(),lawyeon_messenger.team_presence_heartbeat(text),
  lawyeon_messenger.team_profile_save(text,text,text,integer,boolean,integer) to lawyeon_messenger_runtime;
