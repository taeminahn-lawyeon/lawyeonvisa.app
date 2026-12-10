-- Exercise the database worker on the disposable integration database.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  sub_a text:='9711'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sub_b text:='9712'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  setting text:='lawyeon_messenger.google_subject';
  a uuid; b uuid; room uuid; root uuid; scheduled uuid; revoked uuid; unbound uuid; reminder uuid; sent uuid;
  retry uuid:=gen_random_uuid(); due timestamptz:=clock_timestamp()+interval '1 day';
  file jsonb:='[{"name":"fixture.bin","data":"AH8AgA=="}]';
begin
  assert current_database()='messenger_ci','This worker test requires the disposable integration database';
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sub_a,sub_a||'@example.invalid','Delivery A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sub_b,sub_b||'@example.invalid','Delivery B',true) returning id into b;
  perform set_config(setting,sub_a,true);room:=lawyeon_messenger.open_channel('direct',null,array[b]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Fixture root') returning id into root;
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege(current_user,'lawyeon_messenger.deliver_due_messages()','EXECUTE');
  assert not has_column_privilege(current_user,'lawyeon_messenger.delivery_files','bytes','SELECT');
  assert not has_function_privilege('authenticated','lawyeon_messenger.delivery_settings(uuid,text,timestamptz,boolean)','EXECUTE');
  scheduled:=lawyeon_messenger.plan_delivery(retry,'schedule',room,root,'',due,file);
  assert scheduled=lawyeon_messenger.plan_delivery(retry,'schedule',room,root,'',due,file);
  begin
    perform lawyeon_messenger.plan_delivery(retry,'schedule',room,root,'changed',due,file);
    assert false,'Conflicting retry';
  exception when unique_violation then null; end;
  reminder:=lawyeon_messenger.plan_delivery(gen_random_uuid(),'reminder',room,root,'Private reminder',due,'[]');
  perform lawyeon_messenger.change_delivery(reminder,1,'reschedule',due+interval '1 day',null);
  begin
    perform lawyeon_messenger.change_delivery(reminder,1,'cancel',null,null);assert false,'Stale update';
  exception when unique_violation then null;end;
  perform lawyeon_messenger.delivery_settings(room,'mute',null,null);
  perform lawyeon_messenger.delivery_settings(null,'dnd',due,null);
  perform lawyeon_messenger.delivery_settings(null,'desktop',null,true);
  assert exists(select 1 from lawyeon_messenger.delivery_preferences where desktop and dnd_until=due);
  assert exists(select 1 from lawyeon_messenger.channel_alerts where mode='mute');
  perform set_config(setting,sub_b,true);
  assert not exists(select 1 from lawyeon_messenger.delivery_queue where id in(scheduled,reminder));
  assert not exists(select 1 from lawyeon_messenger.delivery_files where job_id=scheduled);
  assert not exists(select 1 from lawyeon_messenger.delivery_preferences where staff_id=a);
  assert not exists(select 1 from lawyeon_messenger.channel_alerts where staff_id=a);
  begin
    perform lawyeon_messenger.change_delivery(reminder,2,'cancel',null,null);assert false,'Not the reminder owner';
  exception when no_data_found then null; end;
  revoked:=lawyeon_messenger.plan_delivery(gen_random_uuid(),'schedule',room,null,'Will lose access',due,'[]');
  reset role;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=room and staff_id=b;
  update lawyeon_messenger.delivery_queue set due_at=clock_timestamp()-interval '3 minutes' where id in(scheduled,revoked,reminder);
  perform set_config(setting,'',true);perform set_config('lawyeon_messenger.google_email','worker-before-fixture@example.invalid',true);
  perform lawyeon_messenger.deliver_due_messages();
  perform lawyeon_messenger.deliver_due_messages();
  assert current_setting(setting,true)='' and current_setting('lawyeon_messenger.google_email',true)='worker-before-fixture@example.invalid';
  select id into strict sent from lawyeon_messenger.messages where request_id=scheduled
     and actor_id=a and display_author='staff' and parent_id=root and attachment_only;
  assert exists(select 1 from lawyeon_messenger.message_files where message_id=sent and bytes=decode('AH8AgA==','base64'));
  assert not exists(select 1 from lawyeon_messenger.delivery_queue where id=scheduled);
  assert not exists(select 1 from lawyeon_messenger.messages where request_id=revoked);
  assert exists(select 1 from lawyeon_messenger.delivery_queue where id=revoked and state='unavailable');
  assert exists(select 1 from lawyeon_messenger.delivery_queue where id=reminder and kind='reminder');
  update lawyeon_messenger.channel_members set can_post=true where channel_id=room and staff_id=b;
  perform set_config(setting,sub_b,true);
  unbound:=lawyeon_messenger.plan_delivery(gen_random_uuid(),'schedule',room,null,'Former identity',due,'[]');
  update lawyeon_messenger.staff set google_subject=null where id=b;
  update lawyeon_messenger.delivery_queue set due_at=clock_timestamp()-interval '1 minute' where id=unbound;
  perform set_config(setting,'',true);perform lawyeon_messenger.deliver_due_messages();
  assert exists(select 1 from lawyeon_messenger.delivery_queue where id=unbound and state='unavailable');
  assert not exists(select 1 from lawyeon_messenger.messages where request_id=unbound);
  set local role lawyeon_messenger_runtime;
  perform set_config(setting,sub_a,true);
  perform lawyeon_messenger.change_delivery(reminder,2,'cancel',null,null);
  assert not exists(select 1 from lawyeon_messenger.delivery_queue where id=reminder);
end $checks$;
rollback;
