-- Extends the private team messenger. Run after the original team schema.
alter table lawyeon_messenger.staff alter column google_subject drop not null;
alter table lawyeon_messenger.staff add column if not exists can_manage_staff boolean not null default false;
alter table lawyeon_messenger.channels add column if not exists case_status text not null default '진행 중'
  check (case_status in ('진행 중','자료 대기','제출 완료','종결'));
alter table lawyeon_messenger.channels add column if not exists next_action text not null default ''
  check (char_length(next_action) <= 500);
alter table lawyeon_messenger.messages add column if not exists request_id uuid;
create unique index if not exists messages_actor_request_idx
  on lawyeon_messenger.messages (actor_id,request_id) where request_id is not null;

-- The installation has one existing approver. Do not promote other employees on a rerun.
update lawyeon_messenger.staff s set can_manage_staff=true
where s.enabled and s.can_post_as_relo and s.google_subject ~ '^[0-9]{1,255}$'
  and (select count(*) from lawyeon_messenger.staff where enabled and can_post_as_relo and google_subject ~ '^[0-9]{1,255}$')=1
  and not exists(select 1 from lawyeon_messenger.staff where can_manage_staff);
update lawyeon_messenger.staff set can_post_as_relo=false where can_post_as_relo;
insert into lawyeon_messenger.staff(id, google_subject, email, display_name, enabled)
values ('626f7400-0000-4000-8000-000000000001','__relo_cloud__','relo@lawyeon.invalid','Relo',true)
on conflict(id) do nothing;

-- A verified human Google subject may resolve an employee. The cloud actor has no Google login.
create or replace function lawyeon_messenger.actor() returns uuid
language sql stable security definer set search_path='' as $$
  select s.id from lawyeon_messenger.staff s
  where s.enabled and s.google_subject=nullif(current_setting('lawyeon_messenger.google_subject',true),'')
    and s.id <> '626f7400-0000-4000-8000-000000000001';
$$;

-- Web writes always carry the authenticated employee's identity.
drop policy if exists messages_author on lawyeon_messenger.messages;
create policy messages_author on lawyeon_messenger.messages for insert to lawyeon_messenger_runtime
  with check (actor_id=lawyeon_messenger.actor() and display_author='staff'
              and lawyeon_messenger.is_member(channel_id,true));
grant insert(request_id) on lawyeon_messenger.messages to lawyeon_messenger_runtime;

create or replace function lawyeon_messenger.directory() returns table(id uuid,name text)
language sql stable security definer set search_path='' as $$
  select s.id,s.display_name from lawyeon_messenger.staff s
  where lawyeon_messenger.actor() is not null and s.enabled
    and s.id <> '626f7400-0000-4000-8000-000000000001'
  order by s.display_name,s.id;
$$;

create or replace function lawyeon_messenger.open_channel(p_kind text,p_name text,p_members uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  v_me uuid := lawyeon_messenger.actor();
  v_bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  v_others uuid[];
  v_id uuid;
  v_name text;
begin
  if v_me is null then raise exception '승인된 구성원이 필요합니다.' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('case','direct') then
    raise exception '지원하지 않는 채널 유형입니다.' using errcode='22023';
  end if;
  if exists (
    select 1 from unnest(p_members) x(id) where not exists (
      select 1 from lawyeon_messenger.staff s where s.id=x.id and s.enabled and s.id<>v_bot
    )
  ) then raise exception '구성원을 확인해 주세요.' using errcode='22023'; end if;
  select coalesce(array_agg(distinct x.id),array[]::uuid[]) into v_others
  from unnest(p_members) x(id) where x.id<>v_me;

  if p_kind='direct' then
    if cardinality(v_others)<>1 then raise exception '대화 상대 한 명을 선택해 주세요.' using errcode='22023'; end if;
    -- Both directions of the pair take the same lock and see a concurrent opener after it commits.
    perform pg_advisory_xact_lock(hashtextextended(least(v_me,v_others[1])::text || greatest(v_me,v_others[1])::text, 1482));
    select c.id into v_id from lawyeon_messenger.channels c
    where c.kind='direct'
      and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=v_me)
      and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=v_others[1])
      and not exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id not in(v_me,v_others[1]))
    order by c.created_at,c.id limit 1;
    if v_id is not null then return v_id; end if;
    v_name:='개인 메시지';
  else
    v_name:=btrim(p_name);
    if v_name is null or v_name !~ '[^[:space:]]' or char_length(v_name)>100 then
      raise exception '사건 채널 이름은 1~100자로 입력해 주세요.' using errcode='22023';
    end if;
    if coalesce(cardinality(p_members),0)=0 then
      select coalesce(array_agg(s.id),array[]::uuid[]) into v_others
      from lawyeon_messenger.staff s where s.enabled and s.id not in (v_me,v_bot);
    end if;
  end if;

  insert into lawyeon_messenger.channels(kind,name) values(p_kind,v_name) returning id into v_id;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
  select v_id,x.id from unnest(array_append(v_others,v_me)) x(id);
  if p_kind='case' then
    insert into lawyeon_messenger.channel_members(channel_id,staff_id)
    select v_id,s.id from lawyeon_messenger.staff s where s.id=v_bot and s.enabled;
  end if;
  return v_id;
end;
$$;

create or replace function lawyeon_messenger.channel_info(p_channel uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('members',coalesce((
    select jsonb_agg(jsonb_build_object('id',s.id,'name',s.display_name) order by s.display_name,s.id)
    from lawyeon_messenger.channel_members m join lawyeon_messenger.staff s on s.id=m.staff_id
    where m.channel_id=c.id and s.enabled
  ), '[]'::jsonb), 'status',case when c.kind='case' then c.case_status end,
  'next_action',case when c.kind='case' then c.next_action end)
  from lawyeon_messenger.channels c where c.id=p_channel and lawyeon_messenger.is_member(c.id,false);
$$;

create or replace function lawyeon_messenger.set_case_info(p_channel uuid,p_status text,p_next text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not lawyeon_messenger.is_member(p_channel,true) then
    raise exception '업무를 수정할 권한이 없습니다.' using errcode='42501';
  end if;
  if p_status is null or p_status not in ('진행 중','자료 대기','제출 완료','종결') or char_length(coalesce(p_next,''))>500 then
    raise exception '사건 진행 상태와 다음 업무를 확인해 주세요.' using errcode='22023';
  end if;
  update lawyeon_messenger.channels set case_status=p_status,next_action=coalesce(btrim(p_next),'')
    where id=p_channel and kind='case';
  if not found then raise exception '사건 채널에서만 수정할 수 있습니다.' using errcode='22023'; end if;
end;
$$;

create or replace function lawyeon_messenger.approve_staff(p_email text,p_name text,p_google_subject text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_email text := lower(btrim(p_email));
  v_name text := btrim(p_name);
  v_id uuid;
  v_existing lawyeon_messenger.staff%rowtype;
begin
  if not exists(select 1 from lawyeon_messenger.staff s where s.id=lawyeon_messenger.actor() and s.can_manage_staff) then
    raise exception '승인 권한이 필요합니다.' using errcode='42501';
  end if;
  if v_email is null or char_length(v_email)>254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
    or v_email='relo@lawyeon.invalid' or v_name is null or v_name !~ '[^[:space:]]'
    or char_length(v_name)>80 or lower(v_name)='relo'
    or (p_google_subject is not null and p_google_subject !~ '^[0-9]{1,255}$') then
    raise exception '승인할 이메일과 표시 이름, Google 식별자를 확인해 주세요.' using errcode='22023';
  end if;
  insert into lawyeon_messenger.staff(email,display_name,google_subject,enabled)
    values(v_email,v_name,p_google_subject,true) on conflict do nothing returning id into v_id;
  if v_id is null then
    select * into v_existing from lawyeon_messenger.staff s where s.email=v_email;
    if not found or not v_existing.enabled or v_existing.display_name<>v_name
       or (p_google_subject is not null and v_existing.google_subject is distinct from p_google_subject) then
      raise exception '기존 계정과 승인 정보가 일치하지 않습니다.' using errcode='22023';
    end if;
    return v_existing.id;
  end if;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
    select c.id,v_id from lawyeon_messenger.channels c where c.kind='announcement';
  return v_id;
end;
$$;

-- Called only for verified email identities where Google is authoritative.
-- Both settings must come from the Edge Function's verified ID token within this transaction.
create or replace function lawyeon_messenger.bind_identity(p_email text) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  v_email text := lower(btrim(p_email));
  v_subject text := nullif(current_setting('lawyeon_messenger.google_subject',true),'');
  v_id uuid;
begin
  if v_subject is null or v_subject !~ '^[0-9]{1,255}$' or v_email is null
     or v_email is distinct from lower(nullif(current_setting('lawyeon_messenger.google_email',true),'')) then
    return null;
  end if;
  update lawyeon_messenger.staff s set google_subject=v_subject
    where s.email=v_email and s.enabled and s.google_subject is null
      and s.id<>'626f7400-0000-4000-8000-000000000001' returning s.id into v_id;
  if v_id is null then
    select s.id into v_id from lawyeon_messenger.staff s where s.email=v_email and s.enabled and s.google_subject=v_subject;
  end if;
  return v_id;
exception when unique_violation then return null;
end;
$$;

-- Called by the privileged cloud integration only. Web roles have no EXECUTE grant.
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
    where c.id=p_channel and c.kind='case' and s.id=v_bot and s.enabled and m.can_post) then
    raise exception 'Relo가 참여하는 사건 채널을 선택해 주세요.' using errcode='42501';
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

revoke all on function lawyeon_messenger.directory(), lawyeon_messenger.open_channel(text,text,uuid[]),
  lawyeon_messenger.channel_info(uuid), lawyeon_messenger.set_case_info(uuid,text,text),
  lawyeon_messenger.approve_staff(text,text,text), lawyeon_messenger.bind_identity(text)
  from public,anon,authenticated,service_role;
grant execute on function lawyeon_messenger.directory(), lawyeon_messenger.open_channel(text,text,uuid[]),
  lawyeon_messenger.channel_info(uuid), lawyeon_messenger.set_case_info(uuid,text,text),
  lawyeon_messenger.approve_staff(text,text,text), lawyeon_messenger.bind_identity(text)
  to lawyeon_messenger_runtime;
revoke all on function lawyeon_messenger.post_relo(uuid,text,uuid,uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
