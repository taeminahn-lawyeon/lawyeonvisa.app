-- Uses only the synthetic admin from workspace-http.test.mjs; the entire fixture rolls back.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key constant text:='lawyeon_messenger.google_subject';
  su text:='9651'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sv text:='9652'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  admin_id uuid; person uuid; another uuid; room uuid; dm uuid; parent uuid; original uuid;
  info jsonb; previous_version bigint;
begin
  select id into strict admin_id from lawyeon_messenger.staff
  where lower(email)='taemin.ahn@lawyeon.com' and google_subject='30001' and can_manage_staff;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(su,su||'@example.invalid','Lifecycle member',true) returning id into person;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sv,sv||'@example.invalid','Lifecycle participant',true) returning id into another;
  perform set_config(key,'30001',true);
  select id into parent from lawyeon_messenger.channels where is_case_root;
  if not found then parent:=lawyeon_messenger.open_channel('case','사건 관리',array[admin_id,person]); end if;
  room:=lawyeon_messenger.open_channel('case','Temporary lifecycle fixture',array[admin_id,person,another]);
  dm:=lawyeon_messenger.open_channel('direct',null,array[person]);
  original:=lawyeon_messenger.post_relo(room,'Existing cloud message',null,gen_random_uuid());
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege('anon','lawyeon_messenger.channel_lifecycle(uuid)','EXECUTE');
  assert not has_table_privilege(current_user,'lawyeon_messenger.channels','UPDATE');
  assert lawyeon_messenger.channel_lifecycle(dm)->>'can_leave'='false';
  assert lawyeon_messenger.channel_lifecycle(parent)->>'can_archive'='false';
  begin
    perform lawyeon_messenger.change_channel_lifecycle(parent,'archive',null,0);
    raise exception 'A protected parent was archived';
  exception when insufficient_privilege then null; end;
  info:=lawyeon_messenger.channel_lifecycle(room);
  assert info->>'archived'='false' and info->>'can_archive'='true' and info->>'can_remove_members'='true';
  previous_version:=(info->>'version')::bigint;
  perform set_config(key,su,true);
  assert lawyeon_messenger.channel_lifecycle(room)->>'can_archive'='false';
  begin
    perform lawyeon_messenger.change_channel_lifecycle(room,'archive',null,previous_version);
    raise exception 'A normal member archived the room';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.change_channel_lifecycle(room,'remove',another,previous_version);
    raise exception 'A normal member removed a teammate';
  exception when insufficient_privilege then null; end;
  perform set_config(key,'30001',true);
  info:=lawyeon_messenger.change_channel_lifecycle(room,'archive',null,previous_version);
  assert info->>'archived'='true' and info->>'can_unarchive'='true' and info->>'conflict'='false';
  assert not lawyeon_messenger.is_member(room,true) and lawyeon_messenger.is_member(room,false);
  assert (select count(*)=1 from lawyeon_messenger.messages where id=original and channel_id=room);
  info:=lawyeon_messenger.change_channel_lifecycle(room,'archive',null,previous_version);
  assert info->>'changed'='false' and info->>'conflict'='false';
  info:=lawyeon_messenger.change_channel_lifecycle(room,'unarchive',null,previous_version);
  assert info->>'archived'='true' and info->>'conflict'='true';
  begin
    perform lawyeon_messenger.set_channel_canvas(room,'Cannot write',0);
    raise exception 'Archived canvas was writable';
  exception when insufficient_privilege then null; end;
  reset role;
  begin
    perform lawyeon_messenger.post_relo(room,'Cannot write',null,gen_random_uuid());
    raise exception 'Cloud writer could post in an archived room';
  exception when insufficient_privilege then null; end;
  set local role lawyeon_messenger_runtime;
  perform set_config(key,'30001',true);
  info:=lawyeon_messenger.change_channel_lifecycle(room,'unarchive',null,(info->>'version')::bigint);
  assert info->>'archived'='false' and lawyeon_messenger.is_member(room,true);
  info:=lawyeon_messenger.change_channel_lifecycle(room,'remove',another,(info->>'version')::bigint);
  assert info->>'changed'='true' and info->>'conflict'='false';
  perform set_config(key,sv,true);
  assert not lawyeon_messenger.is_member(room,false);
  assert not exists(select 1 from lawyeon_messenger.messages where channel_id=room);
  begin
    perform lawyeon_messenger.channel_lifecycle(room);
    raise exception 'Removed participant could inspect private channel state';
  exception when no_data_found then null; end;
  perform set_config(key,su,true);
  info:=lawyeon_messenger.channel_lifecycle(room);
  assert info->>'can_leave'='true';
  info:=lawyeon_messenger.change_channel_lifecycle(room,'leave',null,(info->>'version')::bigint);
  assert info->>'left'='true' and not lawyeon_messenger.is_member(room,false);
  perform set_config(key,'30001',true);
  assert exists(select 1 from lawyeon_messenger.messages where id=original and channel_id=room);
end;
$checks$;
rollback;
