-- Synthetic integration fixtures. No network calls, no live accounts or devices.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  sub_a text:='9511'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sub_b text:='9512'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sub_c text:='9513'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  setting text:='lawyeon_messenger.google_subject';
  target text:='https://fcm.googleapis.com/fcm/send/'||gen_random_uuid()::text;
  ticket text:=repeat('7',64); old_ticket text:=repeat('6',64);
  a uuid; b uuid; c uuid; room uuid; case_room uuid; dm uuid; mention uuid; regular uuid; gone uuid;
  reminder uuid; event uuid; claim record; due timestamptz:=clock_timestamp()+interval '1 day';
begin
  assert current_database()='messenger_ci','Use the disposable integration database';
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sub_a,sub_a||'@example.invalid','Notify A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sub_b,sub_b||'@example.invalid','Notify B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sub_c,sub_c||'@example.invalid','Notify C',true) returning id into c;
  perform set_config(setting,sub_a,true);
  room:=lawyeon_messenger.open_channel('direct',null,array[b]);
  case_room:=lawyeon_messenger.open_channel('case','Notification fixture',array[b]);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.push_devices','SELECT');
  assert not has_table_privilege(current_user,'lawyeon_messenger.push_tickets','SELECT');
  assert not has_table_privilege('authenticated','lawyeon_messenger.notification_inbox','SELECT');
  assert not has_function_privilege(current_user,'lawyeon_messenger.push_key_material(text,text)','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.push_wrapping_seed()','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.start_push_dispatch(text)','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.take_push_jobs()','EXECUTE');
  perform set_config(setting,sub_b,true);
  assert lawyeon_messenger.push_device('register',target,repeat('A',87),repeat('B',22));
  assert lawyeon_messenger.push_device('status',target,null,null);
  perform set_config(setting,sub_c,true);
  assert not lawyeon_messenger.push_device('status',target,null,null);
  assert not lawyeon_messenger.push_device('remove',target,null,null);
  begin
    perform lawyeon_messenger.push_device('register',target,repeat('C',87),repeat('D',22));
    assert false,'Cross-account endpoint claim';
  exception when unique_violation then null;end;
  begin
    perform lawyeon_messenger.push_device('register','https://example.invalid/device',repeat('C',87),repeat('D',22));
    assert false,'Unrecognized provider';
  exception when invalid_parameter_value then null;end;
  perform set_config(setting,sub_b,true);
  perform lawyeon_messenger.delivery_settings(null,'dnd',due,null);
  perform lawyeon_messenger.delivery_settings(case_room,'mentions',null,null);
  reset role;
  perform set_config(setting,sub_a,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Fixture direct message') returning id into dm;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(case_room,a,'@Notify Bob') returning id into regular;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where staff_id=b and message_id=regular);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(case_room,a,'Hello @Notify B.') returning id into mention;
  select id into strict event from lawyeon_messenger.notification_inbox where staff_id=b and message_id=dm;
  assert exists(select 1 from lawyeon_messenger.notification_inbox where staff_id=b and message_id=mention);
  assert not exists(select 1 from lawyeon_messenger.take_push_jobs());
  set local role lawyeon_messenger_runtime;
  perform set_config(setting,sub_c,true);
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where id=event);
  perform lawyeon_messenger.read_notifications(event);
  perform set_config(setting,sub_b,true);
  assert exists(select 1 from lawyeon_messenger.notification_inbox where id=event and read_at is null);
  perform lawyeon_messenger.delivery_settings(case_room,'mute',null,null);
  perform lawyeon_messenger.delivery_settings(null,'dnd',null,null);
  reset role;
  select * into strict claim from lawyeon_messenger.take_push_jobs();
  assert claim.event_id=event and claim.endpoint=target,'Muted mentions stay out of dispatch';
  perform lawyeon_messenger.finish_push_job(claim.event_id,claim.device_id,gen_random_uuid(),'gone');
  assert exists(select 1 from lawyeon_messenger.push_devices where endpoint=target);
  perform lawyeon_messenger.finish_push_job(claim.event_id,claim.device_id,claim.lease,'gone');
  assert not exists(select 1 from lawyeon_messenger.push_devices where endpoint=target);
  perform set_config(setting,sub_a,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(case_room,a,'@Notify B muted') returning id into gone;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=gone and staff_id=b);
  perform set_config(setting,sub_b,true);
  perform lawyeon_messenger.delivery_settings(case_room,'all',null,null);
  perform set_config(setting,sub_a,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(case_room,a,'All updates') returning id into regular;
  assert exists(select 1 from lawyeon_messenger.notification_inbox where message_id=regular and staff_id=b);
  update lawyeon_messenger.messages set deleted_at=clock_timestamp() where id=regular;
  perform set_config(setting,sub_b,true);
  set local role lawyeon_messenger_runtime;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=regular);
  reminder:=lawyeon_messenger.plan_delivery(gen_random_uuid(),'reminder',room,dm,'Private',due,'[]');
  reset role;
  update lawyeon_messenger.delivery_queue set due_at=now()-interval '1 minute' where id=reminder;
  perform lawyeon_messenger.capture_due_reminders(null);perform lawyeon_messenger.capture_due_reminders(null);
  set local role lawyeon_messenger_runtime;
  assert (select count(*)=1 from lawyeon_messenger.notification_inbox where reminder_id=reminder);
  perform lawyeon_messenger.change_delivery(reminder,1,'reschedule',due,null);
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where reminder_id=reminder);
  perform lawyeon_messenger.read_notifications(event);
  assert exists(select 1 from lawyeon_messenger.notification_inbox where id=event and read_at is not null);
  reset role;
  delete from lawyeon_messenger.channel_members where channel_id=room and staff_id=b;
  set local role lawyeon_messenger_runtime;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where id=event);
  reset role;
  insert into lawyeon_messenger.push_tickets values
    (sha256(convert_to(ticket,'UTF8')),now()+interval '1 minute'),(sha256(convert_to(old_ticket,'UTF8')),now()-interval '1 minute');
  assert not lawyeon_messenger.start_push_dispatch(old_ticket);
  assert lawyeon_messenger.start_push_dispatch(ticket);
  assert not lawyeon_messenger.start_push_dispatch(ticket);
end $checks$;
rollback;
