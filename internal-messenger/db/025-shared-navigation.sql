-- The original cases, meeting and QA channels still own their records and retain their UUIDs.
-- The visible menu is selected by fixed identifiers, independent of editable display names.
lock table lawyeon_messenger.staff,lawyeon_messenger.channels in access exclusive mode;
alter table lawyeon_messenger.channels add column nav_visible boolean generated always as (
  coalesce(nav_id in ('operations','business','finance','hr','infrastructure','general_affairs','assembly',
    'inquiries','active_cases','closed_cases','sales','new_business'),false)
) stored;

-- The ALTER already holds this table exclusively for the migration transaction. Permit just
-- the two ordering columns while applying the new layout; keep delete, archive and ID guards.
create or replace trigger protect_navigation before update of nav_id,archived_at or delete on lawyeon_messenger.channels
  for each row execute function lawyeon_messenger.protect_navigation();
update lawyeon_messenger.channels set nav_parent='operations',nav_order=5 where nav_id='assembly';
-- Free the three business slots before moving the phase buckets into place.
update lawyeon_messenger.channels set nav_order=99 where nav_id='cases';
update lawyeon_messenger.channels set nav_order=4 where nav_id='sales';
update lawyeon_messenger.channels set nav_order=5 where nav_id='new_business';
update lawyeon_messenger.channels set nav_parent='business'
  where nav_id in ('inquiries','active_cases','closed_cases');
create or replace trigger protect_navigation before update of nav_id,nav_parent,nav_order,archived_at or delete on lawyeon_messenger.channels
  for each row execute function lawyeon_messenger.protect_navigation();

create function lawyeon_messenger.shared_staff_email(p_email text) returns boolean
language sql immutable strict set search_path='' as $$
  select lower(p_email) in ('taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com');
$$;

create function lawyeon_messenger.default_channel_members() returns uuid[]
language plpgsql stable security definer set search_path='' as $$
begin
  if lawyeon_messenger.actor() is null then raise exception using errcode='42501',message='Approved staff required'; end if;
  return array(select s.id from lawyeon_messenger.staff s where s.enabled and lawyeon_messenger.shared_staff_email(s.email)
    and s.id<>'626f7400-0000-4000-8000-000000000001' order by s.id);
end;
$$;

-- Approvals can arrive before Google binds a subject. Serialize these rare enrollments
-- against opening a new shared channel so concurrent commits cannot miss their membership.
create function lawyeon_messenger.enroll_shared_channel_members() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='staff' then
    if new.enabled is not true or new.id='626f7400-0000-4000-8000-000000000001' or lawyeon_messenger.shared_staff_email(new.email) is not true then
      return null;
    end if;
    if tg_op='UPDATE' then
      if old.enabled and lawyeon_messenger.shared_staff_email(old.email) then return null; end if;
    end if;
  end if;
  perform pg_advisory_xact_lock(318724,25);
  if tg_table_name='channels' then
    insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post)
      select new.id,s.id,true from lawyeon_messenger.staff s where s.enabled
        and s.id<>'626f7400-0000-4000-8000-000000000001' and lawyeon_messenger.shared_staff_email(s.email)
      on conflict(channel_id,staff_id) do nothing;
  else
    insert into lawyeon_messenger.channel_members as m(channel_id,staff_id,can_post)
      select c.id,new.id,true from lawyeon_messenger.channels c where c.kind<>'direct'
      on conflict(channel_id,staff_id) do update set can_post=true where not m.can_post;
  end if;
  return null;
end;
$$;
revoke all on function lawyeon_messenger.shared_staff_email(text),lawyeon_messenger.enroll_shared_channel_members(),
  lawyeon_messenger.default_channel_members() from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.default_channel_members() to lawyeon_messenger_runtime;

-- Repair missing and read-only grants for the four currently approved humans once.
-- Their later explicit leave/removal/permission changes are independent of signing in.
insert into lawyeon_messenger.channel_members as m(channel_id,staff_id,can_post)
  select c.id,s.id,true from lawyeon_messenger.channels c cross join lawyeon_messenger.staff s
    where c.kind<>'direct' and s.enabled and s.id<>'626f7400-0000-4000-8000-000000000001'
      and lawyeon_messenger.shared_staff_email(s.email)
  on conflict(channel_id,staff_id) do update set can_post=true where not m.can_post;

create trigger enroll_new_shared_room after insert on lawyeon_messenger.channels
  for each row when (new.kind<>'direct') execute function lawyeon_messenger.enroll_shared_channel_members();
create trigger enroll_new_shared_staff after insert or update of email,enabled on lawyeon_messenger.staff
  for each row execute function lawyeon_messenger.enroll_shared_channel_members();

-- The creator/requested people and new approvals may already be present through
-- the default enrollment above. Keep the original case, DM and identity behavior.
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
    select * into v_existing from lawyeon_messenger.staff s where s.email=v_email for update;
    if not found or not v_existing.enabled or v_existing.display_name<>v_name
       or (v_existing.google_subject is not null and p_google_subject is not null and v_existing.google_subject<>p_google_subject) then
      raise exception '기존 계정과 승인 정보가 일치하지 않습니다.' using errcode='22023';
    end if;
    if v_existing.google_subject is null and p_google_subject is not null then
      -- An approver may supply the verified subject of a previously approved account exactly once.
      update lawyeon_messenger.staff set google_subject=p_google_subject where id=v_existing.id;
    end if;
    return v_existing.id;
  end if;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id)
    select c.id,v_id from lawyeon_messenger.channels c where c.kind='announcement'
    on conflict(channel_id,staff_id) do nothing;
  return v_id;
end;
$$;
