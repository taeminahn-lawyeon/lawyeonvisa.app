-- Exercise the same RPCs used by channels, sharing and trusted Relo posts.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  k constant text:='lawyeon_messenger.google_subject';
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  sub text:='381'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  me uuid; other_staff uuid; self_room uuid; bot_room uuid; private_pair uuid;
  self_message uuid; prompt_id uuid; reply_id uuid;
  retry_key uuid:=gen_random_uuid();
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sub,sub||'@example.invalid','Personal DM fixture',true) returning id into other_staff;
  perform set_config(k,'30001',true);
  set local role lawyeon_messenger_runtime;
  me:=lawyeon_messenger.actor();
  assert me is not null;
  self_room:=lawyeon_messenger.open_channel('direct',null,array[me]);
  assert self_room=lawyeon_messenger.open_direct_conversation(array[me]);
  assert jsonb_array_length(lawyeon_messenger.channel_info(self_room)->'members')=1;
  assert lawyeon_messenger.channel_info(self_room)->'members'->0->>'id'=me::text;
  assert (select name='나와의 대화' and not is_group_dm from lawyeon_messenger.channels where id=self_room);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(self_room,me,'Private note') returning id into self_message;

  private_pair:=lawyeon_messenger.open_channel('direct',null,array[other_staff]);
  bot_room:=lawyeon_messenger.open_direct_conversation(array[bot]);
  assert bot_room=lawyeon_messenger.open_channel('direct',null,array[bot]) and bot_room<>private_pair and bot_room<>self_room;
  assert jsonb_array_length(lawyeon_messenger.channel_info(bot_room)->'members')=2;
  assert exists(select from jsonb_array_elements(lawyeon_messenger.channel_info(bot_room)->'members') m where m->>'id'=bot::text);
  assert not lawyeon_messenger.can_reply_as_relo(bot_room);
  assert not has_function_privilege(current_user,'lawyeon_messenger.post_relo(uuid,text,uuid,uuid)','EXECUTE');
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(bot_room,me,'Test prompt') returning id into prompt_id;
  begin
    perform lawyeon_messenger.open_direct_conversation(array[other_staff,bot]);
    raise exception 'Relo was admitted into a group conversation';
  exception when invalid_parameter_value then null; end;

  perform set_config(k,sub,true);
  assert not lawyeon_messenger.is_member(self_room,false) and not lawyeon_messenger.is_member(bot_room,false);
  assert not exists(select from lawyeon_messenger.messages where id in (self_message,prompt_id));
  assert self_room<>lawyeon_messenger.open_direct_conversation(array[other_staff]);
  assert bot_room<>lawyeon_messenger.open_direct_conversation(array[bot]);
  reset role;
  assert not exists(select from lawyeon_messenger.channel_members where staff_id=bot and channel_id in (private_pair,self_room));
  reply_id:=lawyeon_messenger.post_relo(bot_room,'Response',prompt_id,retry_key);
  assert reply_id=lawyeon_messenger.post_relo(bot_room,'Response',prompt_id,retry_key);
  assert exists(select from lawyeon_messenger.messages where id=reply_id and actor_id=bot and display_author='relo');
  begin
    perform lawyeon_messenger.post_relo(self_room,'Not a member',null,gen_random_uuid());
    raise exception 'Relo posted into a personal note';
  exception when insufficient_privilege then null; end;
  update lawyeon_messenger.staff set enabled=false where id=bot;
  set local role lawyeon_messenger_runtime;
  begin
    perform lawyeon_messenger.open_channel('direct',null,array[bot]);
    raise exception 'Disabled Relo was reachable';
  exception when invalid_parameter_value then null; end;
end;
$checks$;
rollback;
