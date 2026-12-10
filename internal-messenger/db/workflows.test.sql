begin;
set local plpgsql.check_asserts=on;
do $fixture$
declare
  key constant text:='lawyeon_messenger.google_subject';
  sa text:='9717'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text:='9718'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text:='9719'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; room uuid; separate uuid; msg uuid; manual_id uuid:=gen_random_uuid(); auto_id uuid:=gen_random_uuid();
  failing_id uuid:=gen_random_uuid(); request_key uuid:=gen_random_uuid(); manual jsonb; automatic jsonb; broken jsonb;
  result jsonb; snapshot jsonb; output uuid;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sa,sa||'@example.invalid','Builder owner',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sb,sb||'@example.invalid','Builder member',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sc,sc||'@example.invalid','Builder observer',true) returning id into c;
  perform set_config(key,sa,true);
  room:=lawyeon_messenger.open_channel('case','Builder test room',array[b]);
  separate:=lawyeon_messenger.open_channel('direct',null,array[b]);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.workflows','INSERT');
  assert not has_function_privilege('anon','lawyeon_messenger.workflow_action(uuid,jsonb)','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.execute_workflow(lawyeon_messenger.workflows,uuid,text,uuid)','EXECUTE');
  manual:=jsonb_build_object('id',manual_id,'action','save','version',0,'name','Prepare papers','trigger','manual','enabled',true,
    'steps',jsonb_build_array(jsonb_build_object('type','message','text','Ready for review'),
                              jsonb_build_object('type','task','text','Review the papers')));
  result:=lawyeon_messenger.workflow_action(room,manual); assert (result->>'version')::int=1;
  result:=lawyeon_messenger.workflow_action(room,manual); assert (result->>'version')::int=1;
  snapshot:=lawyeon_messenger.list_workflows(room,0);
  assert jsonb_array_length(snapshot->'workflows')=1 and (snapshot#>>'{workflows,0,can_edit}')::boolean;
  begin
    perform lawyeon_messenger.workflow_action(room,manual||jsonb_build_object('steps',jsonb_build_array(
      jsonb_build_object('type','message','text','Bound to room','channel_id',separate))));
    assert false,'Cross-room steps must be rejected';
  exception when invalid_parameter_value then null; end;
  perform set_config(key,sb,true);
  assert not (lawyeon_messenger.list_workflows(room,0)#>>'{workflows,0,can_edit}')::boolean;
  begin
    perform lawyeon_messenger.workflow_action(room,manual||jsonb_build_object('version',1,'name','Not mine'));
    assert false,'Only the template owner or room administrator may edit';
  exception when insufficient_privilege then null; end;
  result:=lawyeon_messenger.workflow_action(room,jsonb_build_object('id',manual_id,'action','run','request_id',request_key));
  assert result#>>'{run,outcome}'='completed' and jsonb_array_length(result#>'{run,outputs}')=2;
  output:=(result#>>'{run,outputs,0,id}')::uuid;
  assert lawyeon_messenger.visible_author(room,output)='워크플로 · Prepare papers';
  assert exists(select from lawyeon_messenger.list_channel_tasks(room) t where t.title='Review the papers');
  snapshot:=lawyeon_messenger.workflow_action(room,jsonb_build_object('id',manual_id,'action','run','request_id',request_key));
  assert snapshot=result,'A retried manual run must not post or create tasks twice';
  assert (select count(*)=1 from lawyeon_messenger.messages where channel_id=room and display_author='workflow');
  begin
    perform lawyeon_messenger.workflow_action(separate,jsonb_build_object('id',manual_id,'action','run','request_id',gen_random_uuid()));
    assert false,'A known template cannot be run from another joined channel';
  exception when no_data_found then null; end;
  perform set_config(key,sa,true);
  automatic:=manual||jsonb_build_object('id',auto_id,'name','Ready notice','trigger','message_contains','phrase','READY',
    'steps',jsonb_build_array(jsonb_build_object('type','message','text','ready — acknowledged')));
  perform lawyeon_messenger.workflow_action(room,automatic);
  perform set_config(key,sb,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body) values(room,b,'staff','ready now') returning id into msg;
  assert (select count(*)=1 from lawyeon_messenger.messages where channel_id=room and workflow_label='Ready notice');
  assert not exists(select from lawyeon_messenger.messages where channel_id=separate and display_author='workflow');
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body) values(room,b,'staff','unmatched');
  assert jsonb_array_length(lawyeon_messenger.list_workflows(room,0)->'runs')=2,'Generated output must not trigger itself';
  perform set_config(key,sa,true);
  result:=lawyeon_messenger.workflow_action(room,automatic||jsonb_build_object('version',1,'enabled',false));
  assert (result->>'version')::int=2;
  begin
    perform lawyeon_messenger.workflow_action(room,automatic||jsonb_build_object('version',1,'name','Stale definition'));
    assert false,'Concurrent editor must not overwrite a newer definition';
  exception when unique_violation then null; end;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body) values(room,a,'staff','Ready again');
  assert jsonb_array_length(lawyeon_messenger.list_workflows(room,0)->'runs')=2;
  reset role;
  alter table lawyeon_messenger.channel_tasks add constraint workflow_fixture_forced_failure check(title<>'Fixture failing step') not valid;
  set local role lawyeon_messenger_runtime;
  broken:=manual||jsonb_build_object('id',failing_id,'name','Failure check','steps',jsonb_build_array(
    jsonb_build_object('type','message','text','must be rolled back'),jsonb_build_object('type','task','text','Fixture failing step')));
  perform lawyeon_messenger.workflow_action(room,broken);
  result:=lawyeon_messenger.workflow_action(room,jsonb_build_object('id',failing_id,'action','run','request_id',gen_random_uuid()));
  assert result#>>'{run,outcome}'='failed' and result#>'{run,outputs}'='[]'::jsonb;
  assert not exists(select from lawyeon_messenger.messages where channel_id=room and body='must be rolled back');
  perform lawyeon_messenger.workflow_action(room,jsonb_build_object('action','delete','id',manual_id,'version',1));
  snapshot:=lawyeon_messenger.list_workflows(room,0);
  assert jsonb_array_length(snapshot->'workflows')=2 and jsonb_array_length(snapshot->'runs')=3,'History survives removal of a template';
  perform lawyeon_messenger.workflow_action(room,automatic||jsonb_build_object('version',2,'enabled',true));
  reset role;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=room and staff_id=a;
  set local role lawyeon_messenger_runtime;
  assert not (lawyeon_messenger.list_workflows(room,0)->>'can_create')::boolean;
  begin
    perform lawyeon_messenger.workflow_action(room,broken);
    assert false,'Read-only users cannot create or change workflows';
  exception when insufficient_privilege then null; end;
  perform set_config(key,sb,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body) values(room,b,'staff','ready after owner revocation');
  assert jsonb_array_length(lawyeon_messenger.list_workflows(room,0)->'runs')=3;
  if to_regprocedure('lawyeon_messenger.deliver_due_messages()') is not null then
    reset role;
    update lawyeon_messenger.channel_members set can_post=true where channel_id=room and staff_id=a;
    set local role lawyeon_messenger_runtime;
    perform lawyeon_messenger.plan_delivery(request_key,'schedule',room,null,'ready scheduled',now()+interval '1 hour','[]'::jsonb);
    reset role;
    update lawyeon_messenger.delivery_queue set due_at=now()-interval '1 second' where channel_id=room and request_id=request_key;
    perform set_config(key,'',true);
    perform lawyeon_messenger.deliver_due_messages();
    assert coalesce(current_setting(key,true),'')='','Scheduled dispatch must restore the worker identity';
    perform set_config(key,sb,true);
    set local role lawyeon_messenger_runtime;
    assert jsonb_array_length(lawyeon_messenger.list_workflows(room,0)->'runs')=4,'A due, authorized staff post must trigger its message workflow';
  end if;
  perform set_config(key,sc,true);
  begin
    perform lawyeon_messenger.list_workflows(room,0);
    assert false,'Nonmembers cannot view templates or runs';
  exception when no_data_found then null; end;
  reset role;
  delete from lawyeon_messenger.channels where id=room;
  assert not exists(select from lawyeon_messenger.workflows where channel_id=room);
  assert not exists(select from lawyeon_messenger.workflow_runs where workflow_id in (manual_id,auto_id,failing_id));
end;
$fixture$;
rollback;
