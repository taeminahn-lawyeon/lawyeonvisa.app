-- Direct rooms are for people. Keep the existing self room identity and exact
-- participant matching. Single-recipient shares use this same opener.

create or replace function lawyeon_messenger.open_channel(p_kind text,p_name text,p_members uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  v_me uuid := lawyeon_messenger.actor();
  v_bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  v_others uuid[];
  v_peer uuid;
  v_id uuid;
  v_name text;
begin
  if v_me is null then raise exception '승인된 구성원이 필요합니다.' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('case','direct') then
    raise exception '지원하지 않는 채널 유형입니다.' using errcode='22023';
  end if;
  if exists (
    select 1 from unnest(p_members) x(id) where not exists (
      select 1 from lawyeon_messenger.staff s where s.id=x.id and s.enabled
        and s.id<>v_bot
    )
  ) then raise exception '구성원을 확인해 주세요.' using errcode='22023'; end if;
  select coalesce(array_agg(distinct x.id),array[]::uuid[]) into v_others
  from unnest(p_members) x(id) where x.id<>v_me;

  if p_kind='direct' then
    if p_members=array[v_me] then
      v_peer:=v_me;
      v_name:='나와의 대화';
    elsif cardinality(v_others)=1 then
      v_peer:=v_others[1];
      v_name:='개인 메시지';
    else
      raise exception '대화 상대 한 명을 선택해 주세요.' using errcode='22023';
    end if;
    -- Both directions of the pair take the same lock and see a concurrent opener after it commits.
    perform pg_advisory_xact_lock(hashtextextended(least(v_me,v_peer)::text || greatest(v_me,v_peer)::text, 1482));
    select c.id into v_id from lawyeon_messenger.channels c
    where c.kind='direct' and not c.is_group_dm
      and (v_me<>v_peer or (c.created_by=v_me and c.name=v_name))
      and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=v_me)
      and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=v_peer)
      and not exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id not in(v_me,v_peer))
    order by c.created_at,c.id limit 1;
    if v_id is not null then return v_id; end if;
  else
    v_name:=btrim(p_name);
    if v_name is null or v_name !~ '[^[:space:]]' or char_length(v_name)>100 then
      raise exception '사건 채널 이름은 1~100자로 입력해 주세요.' using errcode='22023';
    end if;
  end if;

  insert into lawyeon_messenger.channels(kind,name,created_by) values(p_kind,v_name,v_me) returning id into v_id;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
  select v_id,x.id from unnest(array_append(v_others,v_me)) x(id)
    on conflict(channel_id,staff_id) do nothing;
  if p_kind='case' then
    insert into lawyeon_messenger.channel_members(channel_id,staff_id)
    select v_id,s.id from lawyeon_messenger.staff s where s.id=v_bot and s.enabled;
  end if;
  return v_id;
end;
$$;

-- Old direct rooms remain readable by their members. Check posting authority
-- at use time, including forwards and queued messages addressed by room ID.

create or replace function lawyeon_messenger.is_member(requested_channel uuid,require_post boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from lawyeon_messenger.channel_members m
    join lawyeon_messenger.channels c on c.id=m.channel_id
    where m.channel_id=requested_channel and m.staff_id=lawyeon_messenger.actor()
      and (not require_post or (m.can_post and c.archived_at is null and not (
        c.kind='direct' and not c.is_group_dm and exists (
          select 1 from lawyeon_messenger.channel_members bot
          where bot.channel_id=c.id and bot.staff_id='626f7400-0000-4000-8000-000000000001'::uuid
        )
      )))
  );
$$;

-- The service identity may publish in joined shared channels only.

create or replace function lawyeon_messenger.post_relo(
  p_channel uuid,p_body text,p_parent uuid default null,p_request_id uuid default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  v_previous lawyeon_messenger.messages%rowtype;
  v_id uuid;
begin
  if not exists(select 1 from lawyeon_messenger.channel_members m
    join lawyeon_messenger.staff s on s.id=m.staff_id
    join lawyeon_messenger.channels c on c.id=m.channel_id
    where c.id=p_channel and c.kind in ('case','announcement') and s.id=v_bot and s.enabled and m.can_post) then
    raise exception 'Relo가 참여하는 사건 또는 공지 채널을 선택해 주세요.' using errcode='42501';
  end if;
  if p_body is null or p_body !~ '[^[:space:]]' or char_length(p_body)>12000 then
    raise exception '메시지는 1~12,000자로 입력해 주세요.' using errcode='22023';
  end if;
  if p_parent is not null and not exists(select 1 from lawyeon_messenger.messages m
    where m.id=p_parent and m.channel_id=p_channel and m.parent_id is null) then
    raise exception '이 채널의 원문 메시지를 선택해 주세요.' using errcode='22023';
  end if;
  if p_request_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_bot::text || p_request_id::text,1483));
    select * into v_previous from lawyeon_messenger.messages m where m.actor_id=v_bot and m.request_id=p_request_id;
    if found then
      if v_previous.channel_id<>p_channel or v_previous.body<>p_body or v_previous.parent_id is distinct from p_parent then
        raise exception '이미 사용된 요청 번호입니다.' using errcode='22023';
      end if;
      return v_previous.id;
    end if;
  end if;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body,parent_id,request_id)
    values(p_channel,v_bot,'relo',p_body,p_parent,p_request_id) returning id into v_id;
  return v_id;
end;
$$;

-- Keep self presence for all enabled people and the existing visibility of
-- colleagues' profiles. Shared-channel messages no longer feed this directory.

create or replace function lawyeon_messenger.team_directory_profiles() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.presence_actor();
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
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,
    'presence',case when coalesce(p.away,false) then 'away' when a.active_until>now() then 'active' else 'inactive' end)
    || case when m.has_profile then jsonb_build_object('title',coalesce(p.title,''),
    'emoji',case when p.status_until is null or p.status_until>now() then coalesce(p.status_emoji,'') else '' end,
    'status',case when p.status_until is null or p.status_until>now() then coalesce(p.status_text,'') else '' end,
    'local_time',case when p.time_zone is not null then to_char(now() at time zone p.time_zone,'HH24:MI') end)
      else '{}'::jsonb end
    || case when not coalesce(p.away,false) and a.active_until<=now() and a.last_active_at is not null
      then jsonb_build_object('last_active_days',age_kst.days,
        'last_active_minutes',case when age_kst.minutes<60 then age_kst.minutes
          when age_kst.days=0 then (age_kst.minutes/60)*60 end)
      else '{}'::jsonb end
    || case when m.id=me then jsonb_build_object('self',true) else '{}'::jsonb end
    || case when m.has_profile and can_edit then jsonb_build_object('revision',coalesce(p.revision,0),'away',coalesce(p.away,false),
        'status_until',case when p.status_until>now() then p.status_until end) else '{}'::jsonb end
    order by m.name,m.id),'[]'::jsonb)
  into result from people m
  left join lawyeon_messenger.team_availability a on a.staff_id=m.id
  left join lawyeon_messenger.team_profiles p on p.staff_id=m.id
  cross join lateral (select
    (now() at time zone 'Asia/Seoul')::date - (a.last_active_at at time zone 'Asia/Seoul')::date as days,
    floor(extract(epoch from now()-a.last_active_at)/60)::integer as minutes
  ) age_kst;
  return result;
end;
$$;

drop index lawyeon_messenger.messages_relo_activity;
