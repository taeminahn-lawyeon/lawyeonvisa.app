-- Keep each direct conversation private to its actual members. The self room's
-- reserved name distinguishes it from a human DM whose peer has been disabled.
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
        and (s.id<>v_bot or (p_kind='direct' and p_members=array[v_bot]))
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

create or replace function lawyeon_messenger.open_direct_conversation(p_recipients uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  participants uuid[];
  room uuid;
begin
  if me is null then raise exception 'Staff required' using errcode='42501'; end if;
  if coalesce(cardinality(p_recipients),0) not between 1 and 8 then
    raise exception 'Choose one to eight recipients' using errcode='22023';
  end if;
  if cardinality(p_recipients)=1 then
    return lawyeon_messenger.open_channel('direct',null,p_recipients);
  end if;
  select array_agg(distinct p order by p) into participants from unnest(array_append(p_recipients,me)) p;
  if cardinality(participants) <> cardinality(p_recipients)+1 or exists (
    select 1 from unnest(participants) p where not exists (
      select 1 from lawyeon_messenger.staff s where s.id=p and s.enabled
        and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid
    )
  ) then raise exception 'Invalid recipients' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(array_to_string(participants,','),1301));
  select c.id into room from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members cm on cm.channel_id=c.id
    where c.is_group_dm and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=me)
    group by c.id having array_agg(cm.staff_id order by cm.staff_id)=participants
    order by c.id limit 1;
  if found then return room; end if;
  insert into lawyeon_messenger.channels(kind,name,created_by,is_group_dm)
    values('direct','그룹 메시지',me,true) returning id into room;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id) select room,p from unnest(participants) p;
  return room;
end;
$$;

-- The privileged Relo posting path can respond in its explicit one-to-one DMs.
-- CREATE OR REPLACE retains the existing function privileges.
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
    where c.id=p_channel and s.id=v_bot and s.enabled and m.can_post
      and (c.kind in ('case','announcement')
        or (c.kind='direct' and not c.is_group_dm and c.created_by<>v_bot
          and exists(select 1 from lawyeon_messenger.channel_members human
            join lawyeon_messenger.staff owner on owner.id=human.staff_id and owner.enabled
            where human.channel_id=c.id and human.staff_id=c.created_by)
          and not exists(select 1 from lawyeon_messenger.channel_members other_member
            where other_member.channel_id=c.id and other_member.staff_id not in (v_bot,c.created_by))))) then
    raise exception 'Relo가 참여하고 작성할 수 있는 채널을 선택해 주세요.' using errcode='42501';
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
