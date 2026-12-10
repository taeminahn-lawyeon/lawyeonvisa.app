-- Shared, channel-local workflows. Only the public entry points have runtime grants.
create table lawyeon_messenger.workflows (
  id uuid primary key,
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  created_by uuid not null references lawyeon_messenger.staff(id),
  name text not null check (char_length(name) between 1 and 100),
  trigger_type text not null check (trigger_type in ('manual','message_contains')),
  phrase text,
  steps jsonb not null check (jsonb_typeof(steps)='array' and jsonb_array_length(steps) between 1 and 5),
  enabled boolean not null default true,
  version integer not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  check ((trigger_type='manual' and phrase is null) or
         (trigger_type='message_contains' and phrase is not null and char_length(phrase) between 1 and 120))
);
create index workflows_by_channel on lawyeon_messenger.workflows(channel_id,trigger_type) where deleted_at is null;
create table lawyeon_messenger.workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workflow_id uuid not null references lawyeon_messenger.workflows(id) on delete cascade,
  template_name text not null,
  triggered_by uuid not null references lawyeon_messenger.staff(id),
  trigger_type text not null,
  event_key uuid not null,
  outcome text not null check (outcome in ('running','completed','failed')),
  outputs jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique(workflow_id,triggered_by,trigger_type,event_key)
);
create index workflow_runs_recent on lawyeon_messenger.workflow_runs(workflow_id,created_at desc,id desc);
alter table lawyeon_messenger.workflows enable row level security;
alter table lawyeon_messenger.workflow_runs enable row level security;
revoke all on lawyeon_messenger.workflows,lawyeon_messenger.workflow_runs from
  public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

alter table lawyeon_messenger.messages drop constraint messages_display_author_check;
alter table lawyeon_messenger.messages add constraint messages_display_author_check check (display_author in ('staff','relo','workflow'));
alter table lawyeon_messenger.messages add column workflow_label text
  check ((display_author='workflow' and workflow_label is not null and char_length(workflow_label) between 1 and 100)
    or (display_author<>'workflow' and workflow_label is null));
create or replace function lawyeon_messenger.visible_author(requested_channel uuid, requested_message uuid)
returns text language sql stable security definer set search_path='' as $$
  select case m.display_author when 'relo' then 'Relo' when 'workflow' then '워크플로 · '||m.workflow_label else s.display_name end
  from lawyeon_messenger.messages m join lawyeon_messenger.staff s on s.id=m.actor_id
  where m.channel_id=requested_channel and m.id=requested_message and lawyeon_messenger.is_member(requested_channel,false);
$$;

create function lawyeon_messenger.workflow_steps_valid(steps jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare step jsonb;
begin
  if jsonb_typeof(steps) is distinct from 'array' then return false; end if;
  if jsonb_array_length(steps) not between 1 and 5 then return false; end if;
  for step in select value from jsonb_array_elements(steps) loop
    if jsonb_typeof(step) is distinct from 'object' then return false; end if;
    if (step - array['type','text']) <> '{}'::jsonb
      or coalesce(step->>'type','') not in ('message','task') or jsonb_typeof(step->'text') is distinct from 'string'
      or (step->>'text') !~ '[^[:space:]]'
      or char_length(step->>'text') > (case when step->>'type'='task' then 240 else 12000 end) then return false; end if;
  end loop;
  return true;
end;
$$;

create function lawyeon_messenger.list_workflows(p_channel uuid,p_offset integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me uuid:=lawyeon_messenger.channel_work_actor(p_channel,false);
  writable boolean:=lawyeon_messenger.is_member(p_channel,true);
  templates jsonb; recent jsonb;
begin
  if p_offset is null or p_offset<0 then raise exception using errcode='22023',message='Invalid history offset'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'trigger',w.trigger_type,'phrase',w.phrase,
    'steps',w.steps,'enabled',w.enabled,'version',w.version,'owner_name',s.display_name,
    'can_edit',writable and (w.created_by=me or lawyeon_messenger.can_rename_channel(p_channel)),
    'owner_can_post',s.enabled and coalesce(m.can_post,false)) order by w.name,w.id),'[]'::jsonb) into templates
    from lawyeon_messenger.workflows w join lawyeon_messenger.staff s on s.id=w.created_by
    left join lawyeon_messenger.channel_members m on m.channel_id=w.channel_id and m.staff_id=w.created_by
    where w.channel_id=p_channel and w.deleted_at is null;
  select coalesce(jsonb_agg(to_jsonb(page) order by page.created_at desc,page.id desc),'[]'::jsonb) into recent from (
    select r.id,r.workflow_id,r.template_name,r.trigger_type,r.outcome,r.outputs,r.created_at,s.display_name as actor_name
    from lawyeon_messenger.workflow_runs r join lawyeon_messenger.workflows w on w.id=r.workflow_id
    join lawyeon_messenger.staff s on s.id=r.triggered_by where w.channel_id=p_channel
    order by r.created_at desc,r.id desc limit 21 offset p_offset
  ) page;
  return jsonb_build_object('workflows',templates,'can_create',writable,
    'runs',case when jsonb_array_length(recent)>20 then recent-20 else recent end,
    'next',case when jsonb_array_length(recent)>20 then p_offset+20 end);
end;
$$;

create function lawyeon_messenger.execute_workflow(w lawyeon_messenger.workflows, me uuid, kind text, p_event_key uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  record_id uuid; run lawyeon_messenger.workflow_runs%rowtype; step jsonb;
  output_id uuid; run_outputs jsonb:='[]'::jsonb;
begin
  if me is distinct from lawyeon_messenger.channel_work_actor(w.channel_id,true)
     or not w.enabled or w.deleted_at is not null or w.trigger_type<>kind then
    raise exception using errcode='42501',message='Workflow unavailable';
  end if;
  -- Running an old template must never delegate rights that its creator has since lost.
  perform 1 from lawyeon_messenger.channel_members m join lawyeon_messenger.staff s on s.id=m.staff_id
    where m.channel_id=w.channel_id and m.staff_id=w.created_by and m.can_post and s.enabled for share of m,s;
  if not found then raise exception using errcode='42501',message='Workflow creator can no longer post'; end if;
  insert into lawyeon_messenger.workflow_runs(workflow_id,template_name,triggered_by,trigger_type,event_key,outcome)
    values(w.id,w.name,me,kind,p_event_key,'running') on conflict do nothing returning id into record_id;
  if record_id is null then
    select r.* into strict run from lawyeon_messenger.workflow_runs r where r.workflow_id=w.id and r.triggered_by=me
      and r.trigger_type=kind and r.event_key=p_event_key;
  else
    begin
      for step in select value from jsonb_array_elements(w.steps) loop
        if step->>'type'='task' then
          select (lawyeon_messenger.create_channel_task(w.channel_id,gen_random_uuid(),step->>'text',null,null)->>'id')::uuid into output_id;
        else
          insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,workflow_label,body)
            values(w.channel_id,me,'workflow',w.name,step->>'text') returning id into output_id;
        end if;
        run_outputs:=run_outputs||jsonb_build_array(jsonb_build_object('type',step->>'type','id',output_id));
      end loop;
      update lawyeon_messenger.workflow_runs set outcome='completed',outputs=run_outputs where id=record_id returning * into run;
    exception when others then
      -- PL/pgSQL rolls back every output from this run. The initiating user message and the run history survive.
      update lawyeon_messenger.workflow_runs set outcome='failed',outputs='[]'::jsonb where id=record_id returning * into run;
    end;
  end if;
  return jsonb_build_object('id',run.id,'outcome',run.outcome,'outputs',run.outputs);
end;
$$;

create function lawyeon_messenger.workflow_action(p_channel uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  me uuid:=lawyeon_messenger.channel_work_actor(p_channel,true);
  ident uuid:=(p_input->>'id')::uuid; action text:=p_input->>'action'; w lawyeon_messenger.workflows%rowtype;
  desired integer; title text; trigger_name text; phrase_text text; steps_value jsonb; active boolean; request_key uuid;
begin
  if ident is null or action is null or action not in ('save','delete','run') then
    raise exception using errcode='22023',message='Invalid workflow action'; end if;
  if action='run' then
    request_key:=(p_input->>'request_id')::uuid;
    if request_key is null then raise exception using errcode='22023',message='A run request ID is required'; end if;
    select * into w from lawyeon_messenger.workflows where channel_id=p_channel and id=ident and deleted_at is null for share;
    if not found then raise exception using errcode='P0002',message='Workflow unavailable'; end if;
    return jsonb_build_object('run',lawyeon_messenger.execute_workflow(w,me,'manual',request_key));
  end if;
  desired:=(p_input->>'version')::integer;
  if desired is null or desired<0 then raise exception using errcode='22023',message='Invalid workflow revision'; end if;
  perform pg_advisory_xact_lock(hashtextextended(ident::text,3017));
  select * into w from lawyeon_messenger.workflows where channel_id=p_channel and id=ident for update;
  if w.id is null and (action='delete' or desired<>0) then raise exception using errcode='P0002',message='Workflow unavailable'; end if;
  if w.id is not null and w.created_by<>me and not lawyeon_messenger.can_rename_channel(p_channel) then
    raise exception using errcode='42501',message='Workflow creator or administrator required'; end if;
  if action='delete' then
    if w.deleted_at is not null then return jsonb_build_object('id',ident,'deleted',true); end if;
    if w.version<>desired then raise exception using errcode='23505',message='Workflow has changed'; end if;
    update lawyeon_messenger.workflows set deleted_at=clock_timestamp(),enabled=false,version=version+1 where id=ident;
    return jsonb_build_object('id',ident,'deleted',true);
  end if;
  title:=btrim(p_input->>'name'); trigger_name:=p_input->>'trigger'; phrase_text:=nullif(btrim(p_input->>'phrase'),'');
  steps_value:=p_input->'steps';
  if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' or title is null or char_length(title) not between 1 and 100
     or trigger_name is null or trigger_name not in ('manual','message_contains') or not lawyeon_messenger.workflow_steps_valid(steps_value)
     or (trigger_name='message_contains' and (phrase_text is null or char_length(phrase_text)>120)) then
    raise exception using errcode='22023',message='Invalid workflow definition'; end if;
  active:=(p_input->>'enabled')::boolean;
  if trigger_name='manual' then phrase_text:=null; end if;
  if w.id is null then
    insert into lawyeon_messenger.workflows(id,channel_id,created_by,name,trigger_type,phrase,steps,enabled)
      values(ident,p_channel,me,title,trigger_name,phrase_text,steps_value,active)
      on conflict(id) do nothing returning * into w;
    if w.id is null then raise exception using errcode='P0002',message='Workflow unavailable'; end if;
  elsif w.deleted_at is not null then raise exception using errcode='P0002',message='Workflow unavailable';
  elsif (w.name,w.trigger_type,w.phrase,w.steps,w.enabled) is not distinct from (title,trigger_name,phrase_text,steps_value,active) then null;
  elsif w.version<>desired then raise exception using errcode='23505',message='Workflow has changed';
  else
    update lawyeon_messenger.workflows set name=title,trigger_type=trigger_name,phrase=phrase_text,steps=steps_value,
      enabled=active,version=version+1,updated_at=clock_timestamp() where id=ident returning * into w;
  end if;
  return jsonb_build_object('id',ident,'version',w.version);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode='22023',message='Invalid workflow identifier or revision';
end;
$$;

create function lawyeon_messenger.message_workflows() returns trigger language plpgsql security definer set search_path='' as $$
declare w lawyeon_messenger.workflows%rowtype;
begin
  for w in select t.* from lawyeon_messenger.workflows t
    where t.channel_id=new.channel_id and t.trigger_type='message_contains' and t.enabled and t.deleted_at is null
      and strpos(lower(new.body),lower(t.phrase))>0 order by t.id for share loop
    begin
      perform lawyeon_messenger.execute_workflow(w,new.actor_id,'message_contains',new.id);
    exception when insufficient_privilege or no_data_found then
      -- A revoked or archived workflow cannot block somebody else's ordinary post.
      null;
    end;
  end loop;
  return null;
end;
$$;
create trigger run_message_workflows after insert on lawyeon_messenger.messages for each row
  when(new.display_author='staff' and not new.attachment_only) execute function lawyeon_messenger.message_workflows();
revoke all on function lawyeon_messenger.workflow_steps_valid(jsonb),
  lawyeon_messenger.execute_workflow(lawyeon_messenger.workflows,uuid,text,uuid),lawyeon_messenger.message_workflows(),
  lawyeon_messenger.list_workflows(uuid,integer),lawyeon_messenger.workflow_action(uuid,jsonb)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.list_workflows(uuid,integer),lawyeon_messenger.workflow_action(uuid,jsonb)
  to lawyeon_messenger_runtime;
