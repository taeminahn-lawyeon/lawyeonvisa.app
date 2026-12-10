-- Navigation never confers membership. Client rooms keep their UUID and legacy 사건 parent.
alter table lawyeon_messenger.channels
  add column nav_id text unique,
  add column nav_parent text references lawyeon_messenger.channels(nav_id) on delete restrict,
  add column nav_order smallint,
  add column case_phase text;
create unique index navigation_sibling_order on lawyeon_messenger.channels(nav_parent,nav_order)
  nulls not distinct where nav_id is not null;

alter table lawyeon_messenger.channels drop constraint channels_sidebar_classification;
alter table lawyeon_messenger.channels add constraint channels_sidebar_classification check (
  case sidebar_group
    when 'announcement' then kind='announcement' and sidebar_order is null
    when 'direct' then kind='direct' and sidebar_order is null
    when 'case_root' then kind='case' and is_case_root and sidebar_order is null
    when 'center' then kind='case' and not is_case_root and parent_id is null and sidebar_order between 1 and 4 and sidebar_order is not null
    when 'other' then kind='case' and not is_case_root and parent_id is null and sidebar_order=1 and sidebar_order is not null
    when 'organization' then kind='case' and not is_case_root and parent_id is null and sidebar_order is null and nav_id is not null
    when 'case' then kind='case' and not is_case_root and sidebar_order is null
    else false end);

-- Only this migration supplies structural keys. Later ordinary channels use the stored
-- case root regardless of the room title, including when a former title is reused.
create or replace function lawyeon_messenger.assign_case_parent() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.sidebar_order:=null;
  if new.nav_id is not null then
    new.is_case_root:=new.nav_id='cases';
    new.parent_id:=null;
    new.sidebar_group:=case when new.kind='announcement' then 'announcement'
      when new.is_case_root then 'case_root' else 'organization' end;
  elsif new.kind='case' then
    new.sidebar_group:='case';
    select id into strict new.parent_id from lawyeon_messenger.channels where is_case_root;
    new.case_phase:=case when new.case_status='종결' then 'closed' else 'active' end;
  else
    new.sidebar_group:=new.kind;
  end if;
  return new;
end;
$$;

-- Stable 011 slots identify the original room even if its display name has changed.
-- In a new workspace provision missing system rooms; the QA room is retained only if it existed.
do $provision$
declare
  slot record; room_id uuid; admin_id uuid;
begin
  select id into admin_id from lawyeon_messenger.staff where enabled and can_manage_staff;
  if (select count(*) from lawyeon_messenger.channels where kind='announcement')>1 then
    raise exception 'Cannot map multiple announcement rooms to one navigation slot';
  end if;
  for slot in select * from (values
    (1,'operations',null::text,1,'운영관리',null::text,null::integer),
    (2,'business',null,2,'사업관리',null,null),
    (3,'assembly',null,3,'총회·공지','announcement',null),
    (4,'finance','operations',1,'재무','center',4),
    (5,'hr','operations',2,'HR',null,null),
    (6,'infrastructure','operations',3,'인프라',null,null),
    (7,'general_affairs','operations',4,'총무',null,null),
    (8,'cases','business',1,'사건','case_root',null),
    (9,'sales','business',2,'영업','center',3),
    (10,'new_business','business',3,'신사업',null,null),
    (11,'center_meeting','assembly',1,'센터 회의','center',2),
    (12,'inquiries','cases',1,'문의 사건','center',1),
    (13,'active_cases','cases',2,'진행 사건',null,null),
    (14,'closed_cases','cases',3,'종결 사건',null,null),
    (15,'messenger_qa','infrastructure',1,'메신저 기능 확인','other',1)
  ) as layout(sequence,key,parent,position,title,old_group,old_position) order by sequence loop
    select id into room_id from lawyeon_messenger.channels
      where sidebar_group=slot.old_group and sidebar_order is not distinct from slot.old_position;
    if found then
      update lawyeon_messenger.channels set nav_id=slot.key,nav_parent=slot.parent,nav_order=slot.position,
        name=case when slot.key in ('center_meeting','messenger_qa') then name else slot.title end
        where id=room_id;
    elsif slot.key<>'messenger_qa' then
      insert into lawyeon_messenger.channels(kind,name,created_by,nav_id,nav_parent,nav_order)
        values(case when slot.key='assembly' then 'announcement' else 'case' end,
          slot.title,admin_id,slot.key,slot.parent,slot.position) returning id into room_id;
      insert into lawyeon_messenger.channel_members(channel_id,staff_id)
        select room_id,s.id from lawyeon_messenger.staff s where s.enabled and lower(s.email) in
          ('taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com')
        on conflict do nothing;
    end if;
  end loop;
end;
$provision$;

update lawyeon_messenger.channels set case_phase=case when case_status='종결' then 'closed' else 'active' end
  where sidebar_group='case';
alter table lawyeon_messenger.channels add constraint channel_navigation_shape check (
  (sidebar_group='case' and nav_id is null and nav_parent is null and nav_order is null
    and case_phase is not null and case_phase in ('inquiry','active','closed') and (case_phase='closed')=(case_status='종결'))
  or (sidebar_group='direct' and nav_id is null and nav_parent is null and nav_order is null and case_phase is null)
  or (sidebar_group not in ('case','direct') and nav_id is not null and nav_order is not null and nav_order>0
    and nav_id is distinct from nav_parent and case_phase is null));

-- Preserve explicit inquiries across detailed progress updates. Closing or reopening
-- through the older case-status API also updates the case list on all devices.
create function lawyeon_messenger.sync_case_phase() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.sidebar_group='case' then
    if new.case_phase is distinct from old.case_phase then
      if new.case_phase='closed' then new.case_status:='종결';
      elsif old.case_phase='closed' and new.case_status='종결' then new.case_status:='진행 중';
      end if;
    elsif new.case_status is distinct from old.case_status then
      if new.case_status='종결' then new.case_phase:='closed';
      elsif old.case_phase='closed' then new.case_phase:='active';
      end if;
    end if;
  end if;
  return new;
end;
$$;
create trigger sync_case_phase before update of case_phase,case_status on lawyeon_messenger.channels
  for each row execute function lawyeon_messenger.sync_case_phase();

create function lawyeon_messenger.protect_navigation() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='DELETE' then
    if old.nav_id is not null then raise exception using errcode='42501',message='Navigation rooms cannot be deleted'; end if;
    return old;
  end if;
  if (new.nav_id,new.nav_parent,new.nav_order) is distinct from (old.nav_id,old.nav_parent,old.nav_order)
     or (old.nav_id is not null and new.archived_at is not null and new.archived_at is distinct from old.archived_at) then
    raise exception using errcode='42501',message='Navigation structure is fixed';
  end if;
  return new;
end;
$$;
create trigger protect_navigation before update of nav_id,nav_parent,nav_order,archived_at or delete on lawyeon_messenger.channels
  for each row execute function lawyeon_messenger.protect_navigation();

create or replace function lawyeon_messenger.can_delete_channel(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.can_rename_channel(p_channel) and exists(
    select 1 from lawyeon_messenger.channels c where c.id=p_channel and c.sidebar_group='case'
      and not exists(select 1 from lawyeon_messenger.channels child where child.parent_id=c.id));
$$;

-- Retain existing checks, including case holds and the actor's own membership.
alter function lawyeon_messenger.channel_lifecycle(uuid) rename to room_lifecycle_details;
alter function lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint) rename to apply_room_lifecycle;
revoke all on function lawyeon_messenger.room_lifecycle_details(uuid),lawyeon_messenger.apply_room_lifecycle(uuid,text,uuid,bigint)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
create function lawyeon_messenger.channel_lifecycle(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare state jsonb;
begin
  state:=lawyeon_messenger.room_lifecycle_details(p_channel);
  if exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_id is not null) then
    state:=state || jsonb_build_object('can_archive',false,'can_leave',false);
  end if;
  return state;
end;
$$;
create function lawyeon_messenger.change_channel_lifecycle(p_channel uuid,p_action text,p_member uuid,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_action in ('archive','leave') and lawyeon_messenger.is_member(p_channel,false)
    and exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_id is not null) then
    raise exception using errcode='42501',message='Navigation rooms cannot be archived or left';
  end if;
  return lawyeon_messenger.apply_room_lifecycle(p_channel,p_action,p_member,p_version);
end;
$$;

create function lawyeon_messenger.open_case_channel(p_name text,p_members uuid[],p_phase text) returns uuid
language plpgsql security definer set search_path='' as $$
declare room_id uuid;
begin
  if p_phase is null or p_phase not in ('inquiry','active','closed') then
    raise exception using errcode='22023',message='Invalid case phase';
  end if;
  room_id:=lawyeon_messenger.open_channel('case',p_name,p_members);
  if p_phase<>'active' then update lawyeon_messenger.channels set case_phase=p_phase where id=room_id; end if;
  return room_id;
end;
$$;
create function lawyeon_messenger.set_case_phase(p_channel uuid,p_phase text,p_expected_phase text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype; may_post boolean;
begin
  select c.* into room from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members m on c.id=m.channel_id
    join lawyeon_messenger.staff s on s.id=m.staff_id and s.enabled
    where c.id=p_channel and m.staff_id=lawyeon_messenger.actor() for update of c for share of m,s;
  if not found then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  if room.sidebar_group<>'case' or p_phase is null or p_phase not in ('inquiry','active','closed')
    or p_expected_phase is null or p_expected_phase not in ('inquiry','active','closed') then
    raise exception using errcode='22023',message='Invalid case phase or conversation';
  end if;
  may_post:=lawyeon_messenger.is_member(room.id,true);
  if not may_post then raise exception using errcode='42501',message='A posting member is required'; end if;
  if room.case_phase=p_expected_phase and room.case_phase<>p_phase then
    update lawyeon_messenger.channels set case_phase=p_phase where id=p_channel returning * into room;
  end if;
  return jsonb_build_object('id',room.id,'case_phase',room.case_phase,'conflict',room.case_phase<>p_phase);
end;
$$;

revoke all on function lawyeon_messenger.sync_case_phase(),lawyeon_messenger.protect_navigation(),
  lawyeon_messenger.channel_lifecycle(uuid),lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint),
  lawyeon_messenger.open_case_channel(text,uuid[],text),lawyeon_messenger.set_case_phase(uuid,text,text)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.channel_lifecycle(uuid),lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint),
  lawyeon_messenger.open_case_channel(text,uuid[],text),lawyeon_messenger.set_case_phase(uuid,text,text) to lawyeon_messenger_runtime;
