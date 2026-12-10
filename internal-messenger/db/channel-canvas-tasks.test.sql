-- Disposable CI workspace, schema 010. All fixture writes roll back.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key constant text := 'lawyeon_messenger.google_subject';
  sa text := '9611'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text := '9612'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text := '9613'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; room uuid; other uuid; task uuid; removed uuid;
  first_request uuid := gen_random_uuid(); delete_request uuid := gen_random_uuid();
  today_date date := date '2030-07-01';
  r jsonb;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sa,sa||'@example.invalid','Work fixture A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sb,sb||'@example.invalid','Work fixture B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sc,sc||'@example.invalid','Work fixture C',true) returning id into c;
  perform set_config(key,sa,true);
  room := lawyeon_messenger.open_channel('direct',null,array[b]);
  other := lawyeon_messenger.open_channel('case','Canvas fixture',array[a,c]);

  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.channel_tasks','UPDATE');
  assert not has_function_privilege('anon','lawyeon_messenger.list_channel_tasks(uuid)','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.get_channel_canvas(uuid)','EXECUTE');
  r:=lawyeon_messenger.get_channel_canvas(room);
  assert r->>'body'='' and r->>'version'='0' and r->>'updated_at' is null;
  r:=lawyeon_messenger.set_channel_canvas(room,E'## Work\nFirst line',0);
  assert r->>'version'='1' and r->>'updated_by'=a::text and r->>'conflict'='false';
  assert lawyeon_messenger.get_channel_canvas(other)->>'body'='';
  perform set_config(key,sb,true);
  assert lawyeon_messenger.get_channel_canvas(room)->>'body'=E'## Work\nFirst line';
  r:=lawyeon_messenger.set_channel_canvas(room,'Second line',0);
  assert r->>'conflict'='true' and r->>'version'='1';
  r:=lawyeon_messenger.set_channel_canvas(room,'Second line',1);
  assert r->>'version'='2' and r->>'updated_by'=b::text;
  r:=lawyeon_messenger.set_channel_canvas(room,'Second line',1);
  assert r->>'conflict'='false' and r->>'version'='2';
  begin
    perform lawyeon_messenger.set_channel_canvas(room,repeat('a',20001),2);
    raise exception 'Oversized canvas accepted';
  exception when invalid_parameter_value then null; end;

  perform set_config(key,sa,true);
  r:=lawyeon_messenger.create_channel_task(room,first_request,'  Check documents  ',b,today_date);
  task:=(r->>'id')::uuid;
  assert r->>'title'='Check documents' and r->>'created_by'=a::text and r->>'assignee_id'=b::text;
  assert r->>'due_date'='2030-07-01' and r->>'completed'='false' and r->>'version'='1';
  assert not (r ? 'request_id') and not (r ? 'initial_values');
  r:=lawyeon_messenger.create_channel_task(room,first_request,'Check documents',b,today_date);
  assert r->>'id'=task::text and (select count(*)=1 from lawyeon_messenger.list_channel_tasks(room));
  begin
    perform lawyeon_messenger.create_channel_task(room,first_request,'Another request',b,today_date);
    raise exception 'Different payload accepted for an existing request';
  exception when unique_violation then null; end;
  begin
    perform lawyeon_messenger.create_channel_task(room,gen_random_uuid(),'Invalid assignee',c,null);
    raise exception 'Member of another room accepted as assignee';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.create_channel_task(room,gen_random_uuid(),E' \n ',null,null);
    raise exception 'Blank title accepted';
  exception when invalid_parameter_value then null; end;
  assert (select count(*)=0 from lawyeon_messenger.list_channel_tasks(other));
  begin
    perform lawyeon_messenger.delete_channel_task(other,task,1);
    raise exception 'Task ID accepted against a different accessible room';
  exception when no_data_found then null; end;
  r:=lawyeon_messenger.update_channel_task(room,task,1,'Check updated file',b,null,false);
  assert r->>'version'='2' and r->>'due_date' is null;
  r:=lawyeon_messenger.create_channel_task(room,first_request,'Check documents',b,today_date);
  assert r->>'title'='Check updated file' and r->>'version'='2';
  perform set_config(key,sb,true);
  r:=lawyeon_messenger.update_channel_task(room,task,1,'Check documents',b,today_date,true);
  assert r->>'conflict'='true' and r->>'completed'='false' and r->>'version'='2';
  r:=lawyeon_messenger.update_channel_task(room,task,2,'Check updated file',b,null,true);
  assert r->>'completed'='true' and r->>'version'='3' and r->>'updated_by'=b::text;
  r:=lawyeon_messenger.delete_channel_task(room,task,2);
  assert r->>'conflict'='true' and r->>'deleted'='false' and r->>'version'='3';

  r:=lawyeon_messenger.create_channel_task(room,delete_request,'Temporary task',null,null);
  removed:=(r->>'id')::uuid;
  perform set_config(key,sa,true);
  r:=lawyeon_messenger.delete_channel_task(room,removed,1);
  assert r->>'deleted'='true' and r->>'conflict'='false' and r->>'version'='2' and not (r ? 'title');
  r:=lawyeon_messenger.delete_channel_task(room,removed,1);
  assert r->>'deleted'='true' and r->>'conflict'='false' and r->>'version'='2';
  r:=lawyeon_messenger.update_channel_task(room,removed,1,'Restore',null,null,false);
  assert r->>'deleted'='true' and r->>'conflict'='true';
  perform set_config(key,sb,true);
  r:=lawyeon_messenger.create_channel_task(room,delete_request,'Temporary task',null,null);
  assert r->>'id'=removed::text and r->>'deleted'='true';
  assert (select count(*)=1 from lawyeon_messenger.list_channel_tasks(room));

  reset role;
  update lawyeon_messenger.channel_members set can_post=false where staff_id=b and channel_id=room;
  set local role lawyeon_messenger_runtime;
  assert lawyeon_messenger.get_channel_canvas(room)->>'version'='2';
  assert (select count(*)=1 from lawyeon_messenger.list_channel_tasks(room));
  begin
    perform lawyeon_messenger.set_channel_canvas(room,'Read only',2);
    raise exception 'A read-only member edited the canvas';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.update_channel_task(room,task,3,'Read only',b,null,false);
    raise exception 'A read-only member edited a task';
  exception when insufficient_privilege then null; end;

  perform set_config(key,sc,true);
  begin
    perform lawyeon_messenger.get_channel_canvas(room);
    raise exception 'A nonmember read a DM canvas';
  exception when no_data_found then null; end;
  begin
    perform 1 from lawyeon_messenger.list_channel_tasks(room);
    raise exception 'A nonmember listed DM tasks';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.create_channel_task(room,gen_random_uuid(),'Not a member',null,null);
    raise exception 'A nonmember added a DM task';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.delete_channel_task(room,task,3);
    raise exception 'A nonmember removed a DM task';
  exception when no_data_found then null; end;

  reset role;
  perform set_config(key,sa,true);
  delete from lawyeon_messenger.channel_members where staff_id=b and channel_id=room;
  assert (select count(*)=0 from lawyeon_messenger.messages where channel_id in(room,other));
  set local role lawyeon_messenger_runtime;
  assert (select assignee_id is null and version=4 from lawyeon_messenger.list_channel_tasks(room) where id=task);
  perform set_config(key,sb,true);
  begin
    perform lawyeon_messenger.get_channel_canvas(room);
    raise exception 'A former member retained access';
  exception when no_data_found then null; end;
end;
$checks$;
rollback;
