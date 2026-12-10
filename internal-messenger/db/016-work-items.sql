-- Additional room documents, task lists, shared views, typed fields and task comments.
create table lawyeon_messenger.work_entries (
  id uuid primary key,
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  kind text not null check (kind in ('document','list','view','field','comment')),
  list_id uuid references lawyeon_messenger.work_entries(id) on delete cascade,
  task_id uuid references lawyeon_messenger.channel_tasks(id) on delete cascade,
  title text not null default '' check (char_length(title)<=120),
  body text not null default '' check (char_length(body)<=20000),
  settings jsonb not null default '{}',
  created_by uuid not null references lawyeon_messenger.staff(id),
  updated_by uuid not null references lawyeon_messenger.staff(id),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  version bigint not null default 1 check(version>0),
  check ((kind='comment')=(task_id is not null)),
  check (list_id is null or kind in ('view','field'))
);
create index work_entries_room_kind_idx on lawyeon_messenger.work_entries(channel_id,kind,created_at,id);
create index work_entries_task_idx on lawyeon_messenger.work_entries(task_id,created_at,id) where task_id is not null;
create index work_entries_list_idx on lawyeon_messenger.work_entries(list_id) where list_id is not null;
create table lawyeon_messenger.work_task_lists (
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  list_id uuid not null references lawyeon_messenger.work_entries(id) on delete cascade,
  task_id uuid not null references lawyeon_messenger.channel_tasks(id) on delete cascade,
  primary key(list_id,task_id)
);
create index work_task_lists_task_idx on lawyeon_messenger.work_task_lists(task_id,list_id);
create table lawyeon_messenger.work_field_values (
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  field_id uuid not null references lawyeon_messenger.work_entries(id) on delete cascade,
  task_id uuid not null references lawyeon_messenger.channel_tasks(id) on delete cascade,
  value text not null check(char_length(value)<=1000),
  version bigint not null default 1 check(version>0),
  primary key(field_id,task_id)
);
create index work_values_task_idx on lawyeon_messenger.work_field_values(task_id,field_id);

create function lawyeon_messenger.work_task_visible(p_channel uuid,p_task uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.is_member(p_channel,false) and exists(
    select 1 from lawyeon_messenger.channel_tasks t where t.id=p_task and t.channel_id=p_channel and t.deleted_at is null)
$$;
alter table lawyeon_messenger.work_entries enable row level security;
alter table lawyeon_messenger.work_task_lists enable row level security;
alter table lawyeon_messenger.work_field_values enable row level security;
revoke all on lawyeon_messenger.work_entries,lawyeon_messenger.work_task_lists,lawyeon_messenger.work_field_values
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant select on lawyeon_messenger.work_entries,lawyeon_messenger.work_task_lists,lawyeon_messenger.work_field_values to lawyeon_messenger_runtime;
create policy work_entries_member_read on lawyeon_messenger.work_entries for select to lawyeon_messenger_runtime
  using (lawyeon_messenger.is_member(channel_id,false) and (task_id is null or lawyeon_messenger.work_task_visible(channel_id,task_id)));
create policy work_lists_member_read on lawyeon_messenger.work_task_lists for select to lawyeon_messenger_runtime
  using (lawyeon_messenger.work_task_visible(channel_id,task_id));
create policy work_cells_member_read on lawyeon_messenger.work_field_values for select to lawyeon_messenger_runtime
  using (lawyeon_messenger.work_task_visible(channel_id,task_id));

create function lawyeon_messenger.mutate_work_entry(p_channel uuid,p_kind text,p_id uuid,p_version bigint,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.channel_work_actor(p_channel,true);
  item lawyeon_messenger.work_entries%rowtype;
  list_id_arg uuid := (p_data->>'list_id')::uuid;
  task_id_arg uuid := (p_data->>'task_id')::uuid;
  label text := btrim(coalesce(p_data->>'title',''));
  content text := coalesce(p_data->>'body','');
  conf jsonb := coalesce(p_data->'settings','{}'::jsonb);
  deleting boolean := coalesce((p_data->>'remove')::boolean,false);
  created boolean := false;
begin
  if p_id is null or p_kind not in ('document','list','view','field','comment') or p_version is null or p_version<0 then
    raise exception using errcode='22023',message='Invalid work item';
  end if;
  if not deleting then
    if (p_kind<>'comment' and (label='' or char_length(label)>120)) or
       (p_kind='comment' and (btrim(content)='' or char_length(content)>4000)) or
       char_length(content)>20000 or jsonb_typeof(conf)<>'object' or pg_column_size(conf)>4096 then
      raise exception using errcode='22023',message='Invalid work content';
    end if;
    if p_kind='field' then
      if coalesce(conf->>'type','') not in ('text','number','date','checkbox') then raise exception using errcode='22023',message='Invalid field type'; end if;
      conf:=jsonb_build_object('type',conf->>'type');
    elsif p_kind='view' then
      if coalesce(conf->>'status','') not in ('all','open','done') or coalesce(conf->>'sort','') not in ('created','due','title')
         or coalesce(conf->>'assignee','') not in ('all','me','unassigned') then raise exception using errcode='22023',message='Invalid view'; end if;
      conf:=jsonb_build_object('status',conf->>'status','sort',conf->>'sort','assignee',conf->>'assignee');
    else conf:='{}'::jsonb;
    end if;
    if p_kind not in ('document','comment') then content:=''; end if;
    if p_kind='comment' then label:=''; end if;
    if (p_kind='comment')<>(task_id_arg is not null) or (list_id_arg is not null and p_kind not in ('view','field')) then
      raise exception using errcode='22023',message='Invalid work parent';
    end if;
    if list_id_arg is not null then
      perform 1 from lawyeon_messenger.work_entries w where w.id=list_id_arg and w.channel_id=p_channel and w.kind='list' for key share;
      if not found then raise exception using errcode='P0002',message='List unavailable'; end if;
    end if;
    if task_id_arg is not null then
      perform 1 from lawyeon_messenger.channel_tasks t where t.id=task_id_arg and t.channel_id=p_channel and t.deleted_at is null for share;
      if not found then raise exception using errcode='P0002',message='Task unavailable'; end if;
    end if;
    if p_version=0 then
      insert into lawyeon_messenger.work_entries(id,channel_id,kind,list_id,task_id,title,body,settings,created_by,updated_by)
      values(p_id,p_channel,p_kind,list_id_arg,task_id_arg,label,content,conf,me,me)
      on conflict (id) do nothing returning * into item;
      created:=found;
      if created then return to_jsonb(item)||jsonb_build_object('conflict',false); end if;
    end if;
  end if;
  select * into item from lawyeon_messenger.work_entries where id=p_id and channel_id=p_channel and kind=p_kind for update;
  if not found then raise exception using errcode='P0002',message='Work item unavailable'; end if;
  if item.task_id is not null and not lawyeon_messenger.work_task_visible(p_channel,item.task_id) then raise exception using errcode='P0002',message='Task unavailable'; end if;
  if p_kind='comment' and item.created_by<>me then raise exception using errcode='42501',message='Comment author required'; end if;
  if not deleting then
    if item.list_id is distinct from list_id_arg or item.task_id is distinct from task_id_arg or
       (p_kind='field' and item.settings<>conf) then raise exception using errcode='22023',message='Cannot move an existing definition'; end if;
    if (item.title,item.body,item.settings) is not distinct from (label,content,conf) then return to_jsonb(item)||jsonb_build_object('conflict',false); end if;
  end if;
  if item.version<>p_version then return to_jsonb(item)||jsonb_build_object('conflict',true); end if;
  if deleting then
    delete from lawyeon_messenger.work_entries where id=p_id;
    return jsonb_build_object('id',p_id,'deleted',true,'conflict',false);
  end if;
  update lawyeon_messenger.work_entries set title=label,body=content,settings=conf,
    updated_by=me,updated_at=clock_timestamp(),version=version+1 where id=p_id returning * into item;
  return to_jsonb(item)||jsonb_build_object('conflict',false);
end;
$$;

create function lawyeon_messenger.set_work_cell(p_channel uuid,p_task uuid,p_field uuid,p_value text,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  def lawyeon_messenger.work_entries%rowtype;
  cell lawyeon_messenger.work_field_values%rowtype;
  val text := coalesce(p_value,'');
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,true);
  perform 1 from lawyeon_messenger.channel_tasks where id=p_task and channel_id=p_channel and deleted_at is null for share;
  if not found then raise exception using errcode='P0002',message='Task unavailable'; end if;
  select * into def from lawyeon_messenger.work_entries where id=p_field and channel_id=p_channel and kind='field' for key share;
  if not found then raise exception using errcode='P0002',message='Field unavailable'; end if;
  if def.list_id is not null then
    perform 1 from lawyeon_messenger.work_task_lists where task_id=p_task and list_id=def.list_id for share;
    if not found then raise exception using errcode='P0002',message='Task not in list'; end if;
  end if;
  if p_version is null or p_version<0 or char_length(val)>1000 then raise exception using errcode='22023',message='Invalid cell'; end if;
  if val<>'' then
    if def.settings->>'type'='number' and val !~ '^[+-]?([0-9]+([.][0-9]+)?|[.][0-9]+)$' then raise exception using errcode='22023',message='Invalid number'; end if;
    if def.settings->>'type'='checkbox' and val not in ('true','false') then raise exception using errcode='22023',message='Invalid checkbox'; end if;
    if def.settings->>'type'='date' then
      begin
        if val !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(val::date,'YYYY-MM-DD')<>val then raise exception using errcode='22023',message='Invalid date'; end if;
      exception when datetime_field_overflow or invalid_datetime_format then raise exception using errcode='22023',message='Invalid date'; end;
    end if;
  end if;
  if p_version=0 then
    insert into lawyeon_messenger.work_field_values(channel_id,field_id,task_id,value) values(p_channel,p_field,p_task,val)
      on conflict do nothing returning * into cell;
    if found then return to_jsonb(cell)||jsonb_build_object('conflict',false); end if;
  end if;
  select * into cell from lawyeon_messenger.work_field_values where field_id=p_field and task_id=p_task for update;
  if not found then return jsonb_build_object('value','','version',0,'conflict',true); end if;
  if cell.value=val then return to_jsonb(cell)||jsonb_build_object('conflict',false); end if;
  if cell.version<>p_version then return to_jsonb(cell)||jsonb_build_object('conflict',true); end if;
  update lawyeon_messenger.work_field_values set value=val,version=version+1 where field_id=p_field and task_id=p_task returning * into cell;
  return to_jsonb(cell)||jsonb_build_object('conflict',false);
end;
$$;

create function lawyeon_messenger.set_work_list_member(p_channel uuid,p_task uuid,p_list uuid,p_active boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,true);
  if p_active is null then raise exception using errcode='22023',message='Missing list membership state'; end if;
  perform 1 from lawyeon_messenger.channel_tasks where id=p_task and channel_id=p_channel and deleted_at is null for share;
  if not found then raise exception using errcode='P0002',message='Task unavailable'; end if;
  perform 1 from lawyeon_messenger.work_entries where id=p_list and channel_id=p_channel and kind='list' for key share;
  if not found then raise exception using errcode='P0002',message='List unavailable'; end if;
  if p_active then
    insert into lawyeon_messenger.work_task_lists(channel_id,list_id,task_id) values(p_channel,p_list,p_task) on conflict do nothing;
  else
    delete from lawyeon_messenger.work_task_lists where channel_id=p_channel and list_id=p_list and task_id=p_task;
  end if;
  return p_active;
end;
$$;
revoke all on function lawyeon_messenger.work_task_visible(uuid,uuid),
  lawyeon_messenger.mutate_work_entry(uuid,text,uuid,bigint,jsonb),lawyeon_messenger.set_work_cell(uuid,uuid,uuid,text,bigint),
  lawyeon_messenger.set_work_list_member(uuid,uuid,uuid,boolean)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.work_task_visible(uuid,uuid),
  lawyeon_messenger.mutate_work_entry(uuid,text,uuid,bigint,jsonb),lawyeon_messenger.set_work_cell(uuid,uuid,uuid,text,bigint),
  lawyeon_messenger.set_work_list_member(uuid,uuid,uuid,boolean) to lawyeon_messenger_runtime;

