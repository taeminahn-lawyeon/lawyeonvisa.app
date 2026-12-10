begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  s text := '9719'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  member uuid; room uuid; message uuid;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(s,s||'@example.invalid','Reaction QA',true) returning id into member;
  perform set_config('lawyeon_messenger.google_subject',s,true);
  room:=lawyeon_messenger.open_channel('case','Reaction catalog fixture',array[member]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,member,'Fixture') returning id into message;
  set local role lawyeon_messenger_runtime;
  assert (select count(*)=105 and count(distinct emoji)=105 from lawyeon_messenger.reaction_library());
  assert lawyeon_messenger.supports_reaction('👍') and lawyeon_messenger.supports_reaction('❤️');
  assert lawyeon_messenger.supports_reaction('⚖️') and not lawyeon_messenger.supports_reaction('ordinary text');
  assert not has_function_privilege('anon','lawyeon_messenger.reaction_library()','EXECUTE');
  insert into lawyeon_messenger.reactions(channel_id,message_id,staff_id,emoji) values(room,message,member,'⚖️');
  assert exists (select 1 from lawyeon_messenger.reactions where message_id=message and emoji='⚖️');
  delete from lawyeon_messenger.reactions where channel_id=room and message_id=message and staff_id=member and emoji='⚖️';
  begin
    insert into lawyeon_messenger.reactions(channel_id,message_id,staff_id,emoji) values(room,message,member,'text');
    raise exception 'Invalid emoji accepted';
  exception when check_violation then null; end;
end;
$checks$;
rollback;
