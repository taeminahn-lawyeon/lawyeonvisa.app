begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  key constant text:='lawyeon_messenger.google_subject';
  rpc constant text:='lawyeon_messenger.post_delegated_relo_message(uuid,uuid,text,uuid,boolean,text[],bytea[])';
  subject text:='9641'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  names text[]:=array['memo.txt']; contents bytea[]:=array[convert_to('memo','utf8')];
  operator_id uuid; colleague uuid; room uuid; announcement uuid; dm uuid; self_room uuid; target uuid;
  req uuid:=gen_random_uuid(); human_req uuid:=gen_random_uuid(); thread_req uuid:=gen_random_uuid();
  root_id uuid; thread_id uuid; result jsonb;
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  assert has_function_privilege('lawyeon_messenger_runtime',rpc,'EXECUTE');
  assert not has_function_privilege('anon',rpc,'EXECUTE') and not has_function_privilege('authenticated',rpc,'EXECUTE')
    and not has_function_privilege('service_role',rpc,'EXECUTE');
  perform set_config(key,'30001',true);
  operator_id:=lawyeon_messenger.actor();
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject,subject||'@example.invalid','Channel colleague',true) returning id into colleague;
  room:=lawyeon_messenger.open_channel('case','Delegated channel post',array[colleague]);
  insert into lawyeon_messenger.channels(kind,name,created_by) values('announcement','Announcement fixture',operator_id)
    returning id into announcement;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id) values(announcement,operator_id) on conflict do nothing;
  set constraints lawyeon_messenger.enroll_relo_channel immediate;
  dm:=lawyeon_messenger.open_direct_conversation(array[colleague]);
  self_room:=lawyeon_messenger.open_direct_conversation(array[operator_id]);
  set local role lawyeon_messenger_runtime;
  result:=lawyeon_messenger.post_delegated_relo_message(room,null,'Shared update',req,false,names,contents);
  root_id:=(result->>'id')::uuid;
  assert result->>'replayed'='false';
  assert exists(select from lawyeon_messenger.messages where id=root_id and actor_id=bot and delegated_by=operator_id
    and parent_id is null and display_author='relo');
  assert exists(select from lawyeon_messenger.message_files where message_id=root_id and name=names[1] and checksum=sha256(contents[1]));
  result:=lawyeon_messenger.post_delegated_relo_message(room,null,'Shared update',req,false,names,contents);
  assert result=jsonb_build_object('id',root_id,'replayed',true);
  begin
    perform lawyeon_messenger.post_delegated_relo_message(room,null,'Shared update',req,false,names,array[convert_to('changed','utf8')]);
    raise exception 'Retry changed an attachment';
  exception when unique_violation then null; end;
  begin
    perform lawyeon_messenger.post_delegated_relo_message(room,root_id,'Shared update',req,false,names,contents);
    raise exception 'A root request became a reply';
  exception when unique_violation then null; end;
  begin
    perform lawyeon_messenger.post_delegated_relo_reply(room,null,'Legacy root',gen_random_uuid(),false,'{}','{}');
    raise exception 'Reply-only RPC accepted a root';
  exception when invalid_parameter_value then null; end;
  result:=lawyeon_messenger.post_delegated_relo_reply(room,root_id,'Legacy reply',thread_req,false,'{}','{}');
  thread_id:=(result->>'id')::uuid;
  assert lawyeon_messenger.post_delegated_relo_message(room,root_id,'Legacy reply',thread_req,false,'{}','{}')
    =jsonb_build_object('id',thread_id,'replayed',true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body,request_id) values(room,operator_id,'Personal update',human_req);
  assert exists(select from lawyeon_messenger.messages where request_id=human_req and actor_id=operator_id
    and display_author='staff' and delegated_by is null);
  begin
    perform lawyeon_messenger.post_delegated_relo_message(room,null,'Personal update',human_req,false,'{}','{}');
    raise exception 'Retry changed a human author to Relo';
  exception when unique_violation then null; end;
  begin
    insert into lawyeon_messenger.messages(channel_id,actor_id,body,request_id) values(room,operator_id,'Shared update',req);
    raise exception 'Retry changed a delegated author to a person';
  exception when unique_violation then null; end;
  result:=lawyeon_messenger.post_delegated_relo_message(announcement,null,'첨부파일',gen_random_uuid(),true,names,contents);
  assert exists(select from lawyeon_messenger.messages where id=(result->>'id')::uuid and attachment_only and parent_id is null);
  foreach target in array array[dm,self_room] loop
    begin
      perform lawyeon_messenger.post_delegated_relo_message(target,null,'Private post',gen_random_uuid(),false,'{}','{}');
      raise exception 'A direct conversation accepted a delegated author';
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config(key,subject,true);
  assert lawyeon_messenger.is_member(room,true);
  begin
    perform lawyeon_messenger.post_delegated_relo_message(room,null,'Colleague post',gen_random_uuid(),false,'{}','{}');
    raise exception 'A regular colleague posted as Relo';
  exception when insufficient_privilege then null; end;
  perform set_config(key,'30001',true);
  reset role;
  begin
    perform lawyeon_messenger.post_relo(room,'Shared update',null,req);
    raise exception 'Trusted writer claimed a delegated request';
  exception when invalid_parameter_value then null; end;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=room and staff_id=bot;
  set local role lawyeon_messenger_runtime;
  begin
    perform lawyeon_messenger.post_delegated_relo_message(room,null,'Shared update',req,false,names,contents);
    raise exception 'Replay ignored revoked posting authority';
  exception when insufficient_privilege then null; end;
end;
$checks$;
rollback;
