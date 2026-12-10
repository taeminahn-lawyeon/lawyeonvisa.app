-- Shared canvases and tasks follow the room's existing membership and posting rules.
create table lawyeon_messenger.channel_canvases (
  channel_id uuid primary key references lawyeon_messenger.channels(id) on delete cascade,
  body text not null check (char_length(body) <= 20000),
  version bigint not null default 1 check (version > 0),
  updated_by uuid not null references lawyeon_messenger.staff(id),
  updated_at timestamptz not null default clock_timestamp()
);

create table lawyeon_messenger.channel_tasks (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  title text not null check (char_length(title) <= 240 and title ~ '[^[:space:]]'),
  assignee_id uuid,
  due_date date check (due_date between date '0001-01-01' and date '9999-12-31'),
  completed boolean not null default false,
  created_by uuid not null references lawyeon_messenger.staff(id),
  created_at timestamptz not null default clock_timestamp(),
  updated_by uuid references lawyeon_messenger.staff(id),
  updated_at timestamptz not null default clock_timestamp(),
  version bigint not null default 1 check (version > 0),
  deleted_at timestamptz,
  request_id uuid not null,
  initial_values jsonb not null,
  unique(channel_id,created_by,request_id),
  foreign key(channel_id,assignee_id) references lawyeon_messenger.channel_members(channel_id,staff_id)
    on delete set null (assignee_id)
);
create index channel_tasks_list_idx on lawyeon_messenger.channel_tasks(channel_id,completed,created_at,id)
  where deleted_at is null;
alter table lawyeon_messenger.channel_canvases enable row level security;
alter table lawyeon_messenger.channel_tasks enable row level security;
revoke all on lawyeon_messenger.channel_canvases,lawyeon_messenger.channel_tasks
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
create policy canvases_for_members on lawyeon_messenger.channel_canvases for select to lawyeon_messenger_runtime
  using (lawyeon_messenger.is_member(channel_id,false));
create policy tasks_for_members on lawyeon_messenger.channel_tasks for select to lawyeon_messenger_runtime
  using (deleted_at is null and lawyeon_messenger.is_member(channel_id,false));

create function lawyeon_messenger.channel_work_actor(p_channel uuid,p_write boolean) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare me uuid := lawyeon_messenger.actor();
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  if p_write and not lawyeon_messenger.is_member(p_channel,true) then
    raise exception using errcode='42501',message='Posting permission required';
  end if;
  return me;
end;
$$;

create function lawyeon_messenger.get_channel_canvas(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare item lawyeon_messenger.channel_canvases%rowtype;
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,false);
  select * into item from lawyeon_messenger.channel_canvases where channel_id=p_channel;
  return jsonb_build_object('body',coalesce(item.body,''),'version',coalesce(item.version,0),
    'updated_by',item.updated_by,'updated_at',item.updated_at);
end;
$$;

create function lawyeon_messenger.set_channel_canvas(p_channel uuid,p_body text,p_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.channel_work_actor(p_channel,true);
  item lawyeon_messenger.channel_canvases%rowtype;
  conflict boolean := false;
begin
  if p_body is null or char_length(p_body)>20000 or p_version is null or p_version<0 then
    raise exception using errcode='22023',message='Invalid canvas or version';
  end if;
  if p_version=0 then
    insert into lawyeon_messenger.channel_canvases(channel_id,body,updated_by)
    values(p_channel,p_body,me) on conflict(channel_id) do nothing returning * into item;
  end if;
  if item.version is null then
    select * into item from lawyeon_messenger.channel_canvases where channel_id=p_channel for update;
    if not found then conflict:=true;
    elsif item.body is distinct from p_body then
      if item.version<>p_version then conflict:=true;
      else
        update lawyeon_messenger.channel_canvases set body=p_body,version=version+1,
          updated_by=me,updated_at=clock_timestamp() where channel_id=p_channel returning * into item;
      end if;
    end if;
  end if;
  return jsonb_build_object('body',coalesce(item.body,''),'version',coalesce(item.version,0),
    'updated_by',item.updated_by,'updated_at',item.updated_at,'conflict',conflict);
end;
$$;

-- Membership deletion also increments the task version when the FK clears its assignee.
create function lawyeon_messenger.stamp_channel_task() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.version:=old.version+1;
  new.updated_at:=clock_timestamp();
  new.updated_by:=lawyeon_messenger.actor();
  return new;
end;
$$;
create trigger stamp_channel_task before update on lawyeon_messenger.channel_tasks
  for each row execute function lawyeon_messenger.stamp_channel_task();

create function lawyeon_messenger.check_task_assignee(p_channel uuid,p_assignee uuid) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if p_assignee is not null and not exists (
    select 1 from lawyeon_messenger.channel_members m join lawyeon_messenger.staff s on s.id=m.staff_id
    where m.channel_id=p_channel and s.id=p_assignee and s.enabled
  ) then raise exception using errcode='22023',message='Choose a current member of this room'; end if;
end;
$$;

create function lawyeon_messenger.task_snapshot(item lawyeon_messenger.channel_tasks,conflict boolean) returns jsonb
language sql stable set search_path='' as $$
  select case when item.deleted_at is null then
    (to_jsonb(item) - array['initial_values','request_id','deleted_at']) || jsonb_build_object('deleted',false,'conflict',conflict)
  else jsonb_build_object('id',item.id,'channel_id',item.channel_id,'deleted',true,'version',item.version,
                          'updated_at',item.updated_at,'conflict',conflict) end;
$$;

create function lawyeon_messenger.list_channel_tasks(p_channel uuid)
returns table(id uuid,channel_id uuid,title text,assignee_id uuid,due_date date,completed boolean,
              created_by uuid,created_at timestamptz,updated_by uuid,updated_at timestamptz,version bigint)
language plpgsql stable security definer set search_path='' as $$
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,false);
  return query select t.id,t.channel_id,t.title,t.assignee_id,t.due_date,t.completed,
                      t.created_by,t.created_at,t.updated_by,t.updated_at,t.version
    from lawyeon_messenger.channel_tasks t where t.channel_id=p_channel and t.deleted_at is null
    order by t.completed,t.created_at,t.id;
end;
$$;

create function lawyeon_messenger.create_channel_task(p_channel uuid,p_request uuid,p_title text,p_assignee uuid,p_due date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.channel_work_actor(p_channel,true);
  item lawyeon_messenger.channel_tasks%rowtype;
  label text := btrim(p_title);
  supplied jsonb := jsonb_build_array(label,p_assignee,p_due);
begin
  if p_request is null or label is null or label !~ '[^[:space:]]' or char_length(label)>240 then
    raise exception using errcode='22023',message='A request ID and a short title are required';
  end if;
  -- Serialize retries of this particular create, including concurrent requests from two tabs.
  perform pg_advisory_xact_lock(hashtextextended(me::text||p_channel::text||p_request::text,3010));
  select * into item from lawyeon_messenger.channel_tasks
    where channel_id=p_channel and created_by=me and request_id=p_request;
  if found then
    if item.initial_values is distinct from supplied then
      raise exception using errcode='23505',message='This request ID was already used for another task';
    end if;
  else
    perform lawyeon_messenger.check_task_assignee(p_channel,p_assignee);
    insert into lawyeon_messenger.channel_tasks(channel_id,title,assignee_id,due_date,created_by,updated_by,request_id,initial_values)
    values(p_channel,label,p_assignee,p_due,me,me,p_request,supplied) returning * into item;
  end if;
  return lawyeon_messenger.task_snapshot(item,false);
end;
$$;

create function lawyeon_messenger.update_channel_task(p_channel uuid,p_task uuid,p_version bigint,
  p_title text,p_assignee uuid,p_due date,p_completed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  item lawyeon_messenger.channel_tasks%rowtype;
  label text := btrim(p_title);
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,true);
  if label is null or label !~ '[^[:space:]]' or char_length(label)>240 or p_completed is null
     or p_version is null or p_version<1 then raise exception using errcode='22023',message='Invalid task or version'; end if;
  select * into item from lawyeon_messenger.channel_tasks where channel_id=p_channel and id=p_task for update;
  if not found then raise exception using errcode='P0002',message='Task unavailable'; end if;
  if item.deleted_at is not null then return lawyeon_messenger.task_snapshot(item,true); end if;
  if (item.title,item.assignee_id,item.due_date,item.completed) is not distinct from (label,p_assignee,p_due,p_completed) then
    return lawyeon_messenger.task_snapshot(item,false);
  end if;
  if item.version<>p_version then return lawyeon_messenger.task_snapshot(item,true); end if;
  perform lawyeon_messenger.check_task_assignee(p_channel,p_assignee);
  update lawyeon_messenger.channel_tasks set title=label,assignee_id=p_assignee,due_date=p_due,completed=p_completed
    where id=p_task returning * into item;
  return lawyeon_messenger.task_snapshot(item,false);
end;
$$;

create function lawyeon_messenger.delete_channel_task(p_channel uuid,p_task uuid,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item lawyeon_messenger.channel_tasks%rowtype;
begin
  perform lawyeon_messenger.channel_work_actor(p_channel,true);
  if p_version is null or p_version<1 then raise exception using errcode='22023',message='Invalid task version'; end if;
  select * into item from lawyeon_messenger.channel_tasks where channel_id=p_channel and id=p_task for update;
  if not found then raise exception using errcode='P0002',message='Task unavailable'; end if;
  if item.deleted_at is not null then return lawyeon_messenger.task_snapshot(item,false); end if;
  if item.version<>p_version then return lawyeon_messenger.task_snapshot(item,true); end if;
  update lawyeon_messenger.channel_tasks set deleted_at=clock_timestamp(),assignee_id=null
    where id=p_task returning * into item;
  return lawyeon_messenger.task_snapshot(item,false);
end;
$$;

revoke all on function lawyeon_messenger.channel_work_actor(uuid,boolean),lawyeon_messenger.stamp_channel_task(),
  lawyeon_messenger.check_task_assignee(uuid,uuid),lawyeon_messenger.task_snapshot(lawyeon_messenger.channel_tasks,boolean)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
revoke all on function lawyeon_messenger.get_channel_canvas(uuid),lawyeon_messenger.set_channel_canvas(uuid,text,bigint),
  lawyeon_messenger.list_channel_tasks(uuid),lawyeon_messenger.create_channel_task(uuid,uuid,text,uuid,date),
  lawyeon_messenger.update_channel_task(uuid,uuid,bigint,text,uuid,date,boolean),
  lawyeon_messenger.delete_channel_task(uuid,uuid,bigint)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.get_channel_canvas(uuid),lawyeon_messenger.set_channel_canvas(uuid,text,bigint),
  lawyeon_messenger.list_channel_tasks(uuid),lawyeon_messenger.create_channel_task(uuid,uuid,text,uuid,date),
  lawyeon_messenger.update_channel_task(uuid,uuid,bigint,text,uuid,date,boolean),
  lawyeon_messenger.delete_channel_task(uuid,uuid,bigint) to lawyeon_messenger_runtime;
