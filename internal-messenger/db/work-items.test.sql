-- Execute on a disposable PostgreSQL database after migration 016.
begin;
set local plpgsql.check_asserts=on;
do $workitems$
declare
  key constant text:='lawyeon_messenger.google_subject';
  sa text:='96161'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text:='96162'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text:='96163'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; room uuid; outside uuid; task uuid;
  list uuid:=gen_random_uuid(); doc uuid:=gen_random_uuid(); second uuid:=gen_random_uuid();
  field uuid:=gen_random_uuid(); view_id uuid:=gen_random_uuid(); comment uuid:=gen_random_uuid();
  j jsonb; payload jsonb;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sa,sa||'@example.invalid','Items A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sb,sb||'@example.invalid','Items B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sc,sc||'@example.invalid','Items C',true) returning id into c;
  perform set_config(key,sa,true);
  room:=lawyeon_messenger.open_channel('direct',null,array[b]);
  outside:=lawyeon_messenger.open_channel('direct',null,array[c]);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.work_entries','INSERT');
  assert not has_function_privilege('anon','lawyeon_messenger.mutate_work_entry(uuid,text,uuid,bigint,jsonb)','EXECUTE');
  task:=(lawyeon_messenger.create_channel_task(room,gen_random_uuid(),'Fixture task',b,null)->>'id')::uuid;
  payload:='{"title":"Shared notes","body":"First"}';
  j:=lawyeon_messenger.mutate_work_entry(room,'document',doc,0,payload);
  assert j->>'version'='1' and j->>'conflict'='false' and j->>'created_by'=a::text;
  j:=lawyeon_messenger.mutate_work_entry(room,'document',doc,0,payload);
  assert j->>'version'='1' and j->>'conflict'='false';
  perform lawyeon_messenger.mutate_work_entry(room,'document',second,0,'{"title":"Second"}');
  assert (select count(*)=2 from lawyeon_messenger.work_entries where channel_id=room and kind='document');
  perform set_config(key,sb,true);
  perform lawyeon_messenger.mutate_work_entry(room,'document',doc,1,'{"title":"Edited","body":"Remote"}');
  j:=lawyeon_messenger.mutate_work_entry(room,'document',doc,1,'{"title":"My","body":"Stale"}');
  assert j->>'conflict'='true' and j->>'body'='Remote';
  perform set_config(key,sa,true);
  perform lawyeon_messenger.mutate_work_entry(room,'list',list,0,'{"title":"Matter prep"}');
  perform lawyeon_messenger.mutate_work_entry(room,'field',field,0,jsonb_build_object('list_id',list,'title','Completion','settings',jsonb_build_object('type','number')));
  perform lawyeon_messenger.mutate_work_entry(room,'view',view_id,0,jsonb_build_object('list_id',list,'title','My open','settings','{"status":"open","sort":"due","assignee":"me"}'::jsonb));
  begin
    perform lawyeon_messenger.set_work_cell(room,task,field,'20',0);
    raise exception 'field saved on a task not in this named list';
  exception when sqlstate 'P0002' then null; end;
  assert lawyeon_messenger.set_work_list_member(room,task,list,true);
  assert lawyeon_messenger.set_work_list_member(room,task,list,true);
  j:=lawyeon_messenger.set_work_cell(room,task,field,'20',0);
  assert j->>'value'='20' and j->>'version'='1';
  j:=lawyeon_messenger.set_work_cell(room,task,field,'40',0);
  assert j->>'conflict'='true' and j->>'value'='20';
  begin
    perform lawyeon_messenger.set_work_cell(room,task,field,'not a number',1);
    raise exception 'bad number accepted';
  exception when sqlstate '22023' then null; end;
  perform lawyeon_messenger.mutate_work_entry(room,'comment',comment,0,jsonb_build_object('task_id',task,'body','Please review'));
  perform set_config(key,sb,true);
  assert (select body='Please review' from lawyeon_messenger.work_entries where id=comment);
  begin
    perform lawyeon_messenger.mutate_work_entry(room,'comment',comment,1,jsonb_build_object('task_id',task,'body','Forged edit'));
    raise exception 'peer edited another author comment';
  exception when sqlstate '42501' then null; end;
  begin
    perform lawyeon_messenger.mutate_work_entry(room,'comment',comment,1,'{"remove":true}');
    raise exception 'peer deleted another author comment';
  exception when sqlstate '42501' then null; end;
  perform set_config(key,sc,true);
  assert not exists(select 1 from lawyeon_messenger.work_entries where channel_id=room);
  assert not exists(select 1 from lawyeon_messenger.work_field_values where channel_id=room);
  assert not exists(select 1 from lawyeon_messenger.work_task_lists where channel_id=room);
  begin
    perform lawyeon_messenger.mutate_work_entry(room,'document',doc,2,'{"title":"No","body":"Leak"}');
    raise exception 'outsider wrote to room';
  exception when sqlstate 'P0002' then null; end;
  begin
    perform lawyeon_messenger.mutate_work_entry(outside,'comment',gen_random_uuid(),0,jsonb_build_object('task_id',task,'body','Cross-room'));
    raise exception 'cross-room task accepted';
  exception when sqlstate 'P0002' then null; end;
  reset role;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=room and staff_id=b;
  set local role lawyeon_messenger_runtime;
  perform set_config(key,sb,true);
  assert (select count(*)=2 from lawyeon_messenger.work_entries where channel_id=room and kind='document');
  begin
    perform lawyeon_messenger.set_work_cell(room,task,field,'30',1);
    raise exception 'read-only member changed field value';
  exception when sqlstate '42501' then null; end;
  perform set_config(key,sa,true);
  j:=lawyeon_messenger.mutate_work_entry(room,'list',list,1,'{"remove":true}');
  assert j->>'deleted'='true';
  assert not exists(select 1 from lawyeon_messenger.work_entries where id in(field,view_id));
  assert not exists(select 1 from lawyeon_messenger.work_field_values where field_id=field);
  assert lawyeon_messenger.work_task_visible(room,task);
  perform lawyeon_messenger.delete_channel_task(room,task,1);
  assert not exists(select 1 from lawyeon_messenger.work_entries where id=comment);
end;
$workitems$;
rollback;

