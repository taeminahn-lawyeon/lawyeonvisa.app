-- Synthetic CI administrator only; all rows are rolled back.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  k constant text:='lawyeon_messenger.google_subject';
  su text:='9681'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sv text:='9682'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; case_room uuid; private_room uuid; dm uuid; root uuid; reply uuid; file_id uuid; task uuid;
  source_room uuid; source_post uuid; forwarded_id uuid; ticket bigint; r jsonb;
begin
  select id into strict a from lawyeon_messenger.staff where google_subject='30001' and can_manage_staff
    and lower(email)='taemin.ahn@lawyeon.com';
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(su,su||'@example.invalid','Governance member',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sv,sv||'@example.invalid','Private fixture',true) returning id into c;
  perform set_config(k,su,true);
  private_room:=lawyeon_messenger.open_channel('case','Unrelated fixture',array[b,c]);
  -- On 025+ the administrator first joins by default, then explicitly leaves this unheld room.
  if to_regprocedure('lawyeon_messenger.default_channel_members()') is not null then
    delete from lawyeon_messenger.channel_members where channel_id=private_room and staff_id=a;
  end if;
  dm:=lawyeon_messenger.open_channel('direct',null,array[c]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(dm,b,'Unrelated private DM');
  perform set_config(k,'30001',true);
  case_room:=lawyeon_messenger.open_channel('case','Governance fixture',array[a,b]);
  source_room:=lawyeon_messenger.open_channel('case','Temporary forward source',array[a,c]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body)
    values(source_room,a,'Outside source content') returning id into source_post;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body)
    values(case_room,a,'Original case post') returning id into root;
  insert into lawyeon_messenger.message_files(channel_id,message_id,position,name,bytes)
    values(case_room,root,0,'fixture.bin',decode('01ff','hex')) returning id into file_id;
  perform lawyeon_messenger.set_channel_canvas(case_room,'Frozen canvas',0);
  r:=lawyeon_messenger.create_channel_task(case_room,gen_random_uuid(),'Initial task',b,null);
  task:=(r->>'id')::uuid;
  assert not exists(select 1 from lawyeon_messenger.governance_audit where channel_id=dm);

  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.governance_audit','SELECT');
  assert not has_function_privilege('anon','lawyeon_messenger.begin_matter_export(uuid)','EXECUTE');
  r:=lawyeon_messenger.matter_governance(case_room);
  assert r->>'held'='false' and r->>'is_case'='true' and r->>'version'='0';
  begin
    perform lawyeon_messenger.begin_matter_export(private_room);
    raise exception 'Unjoined private case was exported';
  exception when no_data_found then null; end;
  perform set_config(k,su,true);
  begin
    perform lawyeon_messenger.begin_matter_export(case_room);
    raise exception 'Normal member exported a room';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.set_matter_hold(case_room,true,0,'Governance fixture');
    raise exception 'Normal member enabled a hold';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.matter_governance(dm);
    raise exception 'DM governance was accessible';
  exception when insufficient_privilege then null; end;
  perform set_config(k,'30001',true);
  r:=lawyeon_messenger.set_matter_hold(case_room,true,0,'Governance fixture');
  assert r->>'held'='true' and r->>'version'='1' and r->>'conflict'='false';
  r:=lawyeon_messenger.channel_lifecycle(case_room);
  assert r->>'can_leave'='false';
  begin
    perform lawyeon_messenger.change_channel_lifecycle(case_room,'leave',null,(r->>'version')::bigint);
    raise exception 'The sole administrator could orphan the held case';
  exception when insufficient_privilege then null; end;
  assert lawyeon_messenger.is_member(case_room,false);
  begin
    perform lawyeon_messenger.change_message(case_room,root,'edit','Overwrite',0,null);
    raise exception 'Held message was edited';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.change_message(case_room,root,'delete',null,0,null);
    raise exception 'Held message was removed';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.delete_channel(case_room,'Governance fixture');
    raise exception 'Held channel was removed';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.set_channel_canvas(case_room,'Overwrite',1);
    raise exception 'Held canvas was overwritten';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.delete_channel_task(case_room,task,1);
    raise exception 'Held task was removed';
  exception when insufficient_privilege then null; end;
  reset role;
  begin
    truncate lawyeon_messenger.message_files;
    raise exception 'Bulk truncation ignored an active hold';
  exception when insufficient_privilege then null; end;
  begin
    delete from lawyeon_messenger.message_files where id=file_id;
    raise exception 'Held file was removed';
  exception when insufficient_privilege then null; end;
  set local role lawyeon_messenger_runtime;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body,parent_id)
    values(case_room,a,'New thread reply',root) returning id into reply;
  ticket:=(lawyeon_messenger.begin_matter_export(case_room)->>'ticket')::bigint;
  r:=lawyeon_messenger.matter_export_page(case_room,ticket,null);
  assert jsonb_array_length(r->'messages')=2;
  assert exists(select 1 from jsonb_array_elements(r->'messages') m where m->>'id'=root::text and
    m->'files'->0->>'name'='fixture.bin' and m->'files'->0->>'size'='2' and not ((m->'files'->0) ? 'bytes'));
  assert exists(select 1 from jsonb_array_elements(r->'messages') m where m->>'id'=reply::text and m->>'parent_id'=root::text);
  assert position('Unrelated private DM' in r::text)=0;
  begin
    perform lawyeon_messenger.matter_export_page(private_room,ticket,null);
    raise exception 'Another room accepted the export ticket';
  exception when no_data_found then null; end;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(case_room,a,'Concurrent addition');
  begin
    perform lawyeon_messenger.matter_export_page(case_room,ticket,null);
    raise exception 'An export continued across incompatible versions';
  exception when unique_violation then null; end;
  forwarded_id:=lawyeon_messenger.forward_message(source_room,source_post,case_room,'',gen_random_uuid());
  perform set_config(k,su,true);
  assert (select preview->>'available'='false' from lawyeon_messenger.forward_previews(array[forwarded_id]));
  perform set_config(k,'30001',true);
  r:=lawyeon_messenger.delete_channel(source_room,'Temporary forward source');
  assert r->>'deleted'='true';
  assert (select preview->>'available'='false' from lawyeon_messenger.forward_previews(array[forwarded_id]));
  reset role;
  assert exists(select 1 from lawyeon_messenger.message_forwards where message_id=forwarded_id and source_id=source_post);
  set local role lawyeon_messenger_runtime;
  ticket:=(lawyeon_messenger.begin_matter_export(case_room)->>'ticket')::bigint;
  r:=lawyeon_messenger.matter_export_page(case_room,ticket,null);
  assert exists(select 1 from jsonb_array_elements(r->'messages') x where x->>'id'=forwarded_id::text and x->>'forwarded'='true');
  assert position(source_post::text in r::text)=0 and position('Outside source content' in r::text)=0;
  r:=lawyeon_messenger.set_matter_hold(case_room,false,0,'Governance fixture');
  assert r->>'conflict'='true' and r->>'held'='true';
  r:=lawyeon_messenger.set_matter_hold(case_room,false,1,'Wrong case');
  assert r->>'conflict'='true' and r->>'held'='true';

  -- Removing access still works under hold, including the task assignee FK.
  r:=lawyeon_messenger.channel_lifecycle(case_room);
  perform lawyeon_messenger.change_channel_lifecycle(case_room,'remove',b,(r->>'version')::bigint);
  assert (select assignee_id is null from lawyeon_messenger.list_channel_tasks(case_room) where id=task);
  r:=lawyeon_messenger.set_matter_hold(case_room,false,1,'Governance fixture');
  assert r->>'held'='false' and r->>'conflict'='false';
  assert lawyeon_messenger.channel_lifecycle(case_room)->>'can_leave'='true';
  perform lawyeon_messenger.change_message(case_room,root,'edit','After release',0,null);
  assert exists(select 1 from lawyeon_messenger.governance_events(case_room,false,null) where event='hold_applied');
  assert exists(select 1 from lawyeon_messenger.governance_events(case_room,false,null) where event='hold_released');
  assert exists(select 1 from lawyeon_messenger.governance_events(case_room,false,null) where event='history_export_requested');
  assert not exists(select 1 from lawyeon_messenger.governance_events(case_room,true,null) where channel_id in (dm,private_room));
end;
$checks$;
rollback;
