-- Use the existing approved identity; granting a second administrative seat is not supported.
update lawyeon_messenger.staff
set can_manage_staff = (enabled and lower(email)='taemin.ahn@lawyeon.com' and id<>'626f7400-0000-4000-8000-000000000001')
where can_manage_staff is distinct from
  (enabled and lower(email)='taemin.ahn@lawyeon.com' and id<>'626f7400-0000-4000-8000-000000000001');
create unique index staff_single_messenger_admin on lawyeon_messenger.staff(can_manage_staff) where can_manage_staff;
alter table lawyeon_messenger.staff add constraint staff_messenger_admin_identity check (
  can_manage_staff = (enabled and lower(email)='taemin.ahn@lawyeon.com' and id<>'626f7400-0000-4000-8000-000000000001')
);
create function lawyeon_messenger.sync_channel_admin() returns trigger
language plpgsql set search_path='' as $$
begin
  new.can_manage_staff := new.enabled and lower(new.email)='taemin.ahn@lawyeon.com'
                          and new.id<>'626f7400-0000-4000-8000-000000000001';
  return new;
end;
$$;
create trigger sync_channel_admin before insert or update of email,enabled,can_manage_staff on lawyeon_messenger.staff
for each row execute function lawyeon_messenger.sync_channel_admin();

-- Resolve legacy names once under the old unique index. All subsequent rendering uses stable metadata.
alter table lawyeon_messenger.channels add column sidebar_group text,add column sidebar_order smallint;
update lawyeon_messenger.channels set sidebar_group = case
  when kind='announcement' then 'announcement' when kind='direct' then 'direct' when is_case_root then 'case_root'
  when parent_id is null and name in ('문의·수임','센터 회의','웹사이트·마케팅','회계·정산') then 'center'
  when parent_id is null and name='메신저 기능 확인' then 'other' else 'case' end;
update lawyeon_messenger.channels set sidebar_order = case when sidebar_group='other' then 1
  else array_position(array['문의·수임','센터 회의','웹사이트·마케팅','회계·정산'],name) end
where sidebar_group in ('center','other');
alter table lawyeon_messenger.channels alter column sidebar_group set not null;
alter table lawyeon_messenger.channels add constraint channels_sidebar_classification check (
  case sidebar_group
    when 'announcement' then kind='announcement' and sidebar_order is null
    when 'direct' then kind='direct' and sidebar_order is null
    when 'case_root' then kind='case' and is_case_root and sidebar_order is null
    when 'center' then kind='case' and not is_case_root and parent_id is null and sidebar_order is not null and sidebar_order between 1 and 4
    when 'other' then kind='case' and not is_case_root and parent_id is null and sidebar_order is not null and sidebar_order=1
    when 'case' then kind='case' and not is_case_root and sidebar_order is null
    else false end
);
create unique index channels_sidebar_slot on lawyeon_messenger.channels(sidebar_group,sidebar_order)
  where sidebar_order is not null;
-- A removed operating room must not silently return when someone later uses its old name.
create table lawyeon_messenger.provisioned_sidebar_slots(slot smallint primary key check(slot between 1 and 5));
alter table lawyeon_messenger.provisioned_sidebar_slots enable row level security;
revoke all on lawyeon_messenger.provisioned_sidebar_slots from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
insert into lawyeon_messenger.provisioned_sidebar_slots(slot)
select case when sidebar_group='other' then 5 else sidebar_order end
from lawyeon_messenger.channels where sidebar_group in ('center','other');
drop index lawyeon_messenger.channels_workspace_names;

create or replace function lawyeon_messenger.assign_case_parent() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  slot_number smallint;
  trusted_creator boolean;
begin
  new.sidebar_order:=null;
  if new.kind<>'case' then new.sidebar_group:=new.kind; return new; end if;
  new.sidebar_group:='case';
  select exists(select 1 from lawyeon_messenger.staff where id=new.created_by and enabled and can_manage_staff) into trusted_creator;
  if new.name='사건 관리' and not exists(select 1 from lawyeon_messenger.channels where is_case_root) then
    perform pg_advisory_xact_lock(318724,8);
    if not exists(select 1 from lawyeon_messenger.channels where is_case_root) then
      if not trusted_creator then raise exception using errcode='42501',message='Workspace administrator required'; end if;
      new.is_case_root:=true; new.sidebar_group:='case_root';
      return new;
    end if;
  end if;
  slot_number:=array_position(array['문의·수임','센터 회의','웹사이트·마케팅','회계·정산','메신저 기능 확인'],new.name);
  if slot_number is not null and trusted_creator then
    insert into lawyeon_messenger.provisioned_sidebar_slots(slot) values(slot_number) on conflict do nothing;
    if found then
      new.sidebar_group:=case when slot_number=5 then 'other' else 'center' end;
      new.sidebar_order:=case when slot_number=5 then 1 else slot_number end;
      return new;
    end if;
  end if;
  select id into new.parent_id from lawyeon_messenger.channels where is_case_root;
  if not found then
    perform pg_advisory_xact_lock(318724,8);
    select id into new.parent_id from lawyeon_messenger.channels where is_case_root;
  end if;
  return new;
end;
$$;
create or replace function lawyeon_messenger.attach_existing_cases() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update lawyeon_messenger.channels set parent_id=new.id where sidebar_group='case' and parent_id is null;
  return null;
end;
$$;
create function lawyeon_messenger.keep_sidebar_identity() returns trigger
language plpgsql set search_path='' as $$
begin
  if (new.sidebar_group,new.sidebar_order,new.kind,new.is_case_root) is distinct from
     (old.sidebar_group,old.sidebar_order,old.kind,old.is_case_root) then
    raise exception using errcode='22023',message='The room identity is fixed';
  end if;
  return new;
end;
$$;
create trigger keep_sidebar_identity before update of sidebar_group,sidebar_order,kind,is_case_root on lawyeon_messenger.channels
for each row execute function lawyeon_messenger.keep_sidebar_identity();

create function lawyeon_messenger.can_rename_channel(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members m on m.channel_id=c.id
    join lawyeon_messenger.staff s on s.id=m.staff_id
    where c.id=p_channel and c.kind<>'direct' and s.id=lawyeon_messenger.actor() and s.enabled and s.can_manage_staff);
$$;
create or replace function lawyeon_messenger.can_manage_case_members(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.can_rename_channel(p_channel) and exists(
    select 1 from lawyeon_messenger.channels where id=p_channel and kind='case');
$$;
create function lawyeon_messenger.can_delete_channel(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.can_rename_channel(p_channel) and exists(
    select 1 from lawyeon_messenger.channels c where c.id=p_channel and c.kind='case' and not c.is_case_root
      and not exists(select 1 from lawyeon_messenger.channels child where child.parent_id=c.id));
$$;

create function lawyeon_messenger.lock_channel_settings(p_channel uuid) returns lawyeon_messenger.channels
language plpgsql security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype;
begin
  if not lawyeon_messenger.is_member(p_channel,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  if not lawyeon_messenger.can_rename_channel(p_channel) then
    raise exception using errcode='42501',message='Workspace administrator required';
  end if;
  select c.* into room from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members m on m.channel_id=c.id
    join lawyeon_messenger.staff s on s.id=m.staff_id
    where c.id=p_channel and c.kind<>'direct' and s.id=lawyeon_messenger.actor() and s.enabled and s.can_manage_staff
    for update of c for share of m,s;
  if not found then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  return room;
end;
$$;

create function lawyeon_messenger.rename_channel(p_channel uuid,p_name text,p_expected_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  room lawyeon_messenger.channels%rowtype;
  spaces constant text := U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  new_name text := btrim(p_name,spaces);
begin
  select * into room from lawyeon_messenger.lock_channel_settings(p_channel);
  if p_expected_name is null or new_name is null or char_length(new_name) not between 1 and 100 or
     p_name ~ U&'[\0001-\001F\007F-\009F]' then
    raise exception using errcode='22023',message='Invalid channel name';
  end if;
  if room.name<>new_name then
    if room.name<>p_expected_name then
      return jsonb_build_object('id',room.id,'name',room.name,'conflict',true);
    end if;
    perform pg_advisory_xact_lock(hashtextextended(lower(new_name),3011));
    if exists(select 1 from lawyeon_messenger.channels c where c.id<>p_channel and c.kind<>'direct'
      and lower(btrim(c.name,spaces))=lower(new_name) and lawyeon_messenger.is_member(c.id,false)) then
      raise exception using errcode='23505',message='A channel you can access already uses that name';
    end if;
    update lawyeon_messenger.channels set name=new_name where id=p_channel;
  end if;
  return jsonb_build_object('id',room.id,'name',new_name,'conflict',false);
end;
$$;

create function lawyeon_messenger.delete_channel(p_channel uuid,p_expected_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  room lawyeon_messenger.channels%rowtype;
begin
  select * into room from lawyeon_messenger.lock_channel_settings(p_channel);
  if not lawyeon_messenger.can_delete_channel(p_channel) then
    raise exception using errcode='42501',message='This channel cannot be deleted';
  end if;
  if p_expected_name is null then raise exception using errcode='22023',message='Expected channel name required'; end if;
  if room.name<>p_expected_name then return jsonb_build_object('id',room.id,'name',room.name,'deleted',false,'conflict',true); end if;
  -- Channel-, message-, and membership-scoped FKs cascade. The parent FK restricts removal of a room with children.
  delete from lawyeon_messenger.channels where id=p_channel;
  return jsonb_build_object('id',room.id,'name',room.name,'deleted',true,'conflict',false);
end;
$$;

revoke all on function lawyeon_messenger.sync_channel_admin(),lawyeon_messenger.keep_sidebar_identity(),
  lawyeon_messenger.lock_channel_settings(uuid) from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
revoke all on function lawyeon_messenger.can_rename_channel(uuid),lawyeon_messenger.can_delete_channel(uuid),
  lawyeon_messenger.rename_channel(uuid,text,text),lawyeon_messenger.delete_channel(uuid,text)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.can_rename_channel(uuid),lawyeon_messenger.can_delete_channel(uuid),
  lawyeon_messenger.rename_channel(uuid,text,text),lawyeon_messenger.delete_channel(uuid,text)
  to lawyeon_messenger_runtime;
