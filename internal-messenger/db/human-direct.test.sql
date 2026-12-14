begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  k constant text:='lawyeon_messenger.google_subject';
  subject text:='9640'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  me uuid; peer uuid; history uuid; old_message uuid; self_room uuid; note uuid;
  pair_room uuid; shared_room uuid; post uuid; roster jsonb;
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  perform set_config(k,'30001',true);
  me:=lawyeon_messenger.actor();
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject,subject||'@example.invalid','Human contact',true) returning id into peer;
  -- Reproduce a pre-upgrade room with the original posting grants and its history.
  insert into lawyeon_messenger.channels(kind,name,created_by)
    values('direct','Previous service conversation',me) returning id into history;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post) values(history,bot,true),(history,me,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body)
    values(history,bot,'relo','Existing message') returning id into old_message;
  set local role lawyeon_messenger_runtime;
  begin
    perform lawyeon_messenger.open_channel('direct',null,array[bot]);
    raise exception 'The direct opener returned an old service room';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.open_direct_conversation(array[bot]);
    raise exception 'Recipient selection admitted the service identity';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.open_direct_conversation(array[peer,bot]);
    raise exception 'A group accepted the service identity';
  exception when invalid_parameter_value then null; end;
  assert lawyeon_messenger.is_member(history,false) and not lawyeon_messenger.is_member(history,true);
  assert exists(select from lawyeon_messenger.messages where id=old_message);
  begin
    insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(history,me,'Stale client send');
    raise exception 'Sender wrote into a historical service room';
  exception when insufficient_privilege then null; end;

  self_room:=lawyeon_messenger.open_channel('direct',null,array[me]);
  assert self_room=lawyeon_messenger.open_direct_conversation(array[me])
    and jsonb_array_length(lawyeon_messenger.channel_info(self_room)->'members')=1;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(self_room,me,'Private note') returning id into note;
  begin
    perform lawyeon_messenger.forward_message(self_room,note,history,'',gen_random_uuid());
    raise exception 'A forward wrote into the historical service room';
  exception when insufficient_privilege then null; end;
  pair_room:=lawyeon_messenger.open_direct_conversation(array[peer]);
  assert lawyeon_messenger.is_member(pair_room,true) and pair_room<>self_room and pair_room<>history;
  perform lawyeon_messenger.team_presence_heartbeat(null);
  roster:=lawyeon_messenger.team_directory_profiles();
  assert roster @> jsonb_build_array(jsonb_build_object('id',me,'self',true,'presence','active'));
  assert not exists(select from jsonb_array_elements(roster) e where e->>'id'=bot::text or e ? 'service');
  reset role;
  update lawyeon_messenger.team_availability set
    active_until=now()-interval '7 minutes',last_active_at=now()-interval '8 minutes' where staff_id=me;
  begin
    perform lawyeon_messenger.post_relo(history,'New service reply',old_message,gen_random_uuid());
    raise exception 'The privileged service writer accepted a direct room';
  exception when insufficient_privilege then null; end;
  -- The service can still join and reply in a shared channel.
  shared_room:=lawyeon_messenger.open_channel('case','Shared service channel',array[peer]);
  post:=lawyeon_messenger.post_relo(shared_room,'Shared reply',null,gen_random_uuid());
  assert exists(select from lawyeon_messenger.messages where id=post and actor_id=bot and display_author='relo');
  set local role lawyeon_messenger_runtime;
  roster:=lawyeon_messenger.team_directory_profiles();
  assert roster @> jsonb_build_array(jsonb_build_object('id',me,'self',true,'presence','inactive','last_active_minutes',8));
  assert not exists(select from jsonb_array_elements(roster) e where e->>'id'=bot::text);
  perform set_config(k,subject,true);
  assert pair_room=lawyeon_messenger.open_channel('direct',null,array[me]);
  assert not lawyeon_messenger.is_member(history,false) and not lawyeon_messenger.is_member(self_room,false);
  assert not exists(select from lawyeon_messenger.messages where id in (old_message,note));
  begin
    perform lawyeon_messenger.open_channel('direct',null,array[bot]);
    raise exception 'The direct opener created a new service room';
  exception when invalid_parameter_value then null; end;
  perform lawyeon_messenger.team_presence_heartbeat(null);
  roster:=lawyeon_messenger.team_directory_profiles();
  assert jsonb_array_length(roster)=1 and roster @> jsonb_build_array(jsonb_build_object('id',peer,'self',true,'presence','active'));
  reset role;
  assert not exists(select from lawyeon_messenger.channel_members where staff_id=bot and channel_id in (self_room,pair_room));
end;
$checks$;
rollback;
