-- Synthetic accounts and a fake device only. No push worker or network calls.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key_name constant text := 'lawyeon_messenger.google_subject';
  sa text := '8311'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text := '8312'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text := '8313'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  device text := 'https://fcm.googleapis.com/fcm/send/'||gen_random_uuid()::text;
  a uuid; b uuid; c uuid; room uuid; dm uuid; root uuid; msg uuid; queued uuid; job record;
  oldest uuid; latest uuid;
begin
  if current_database()<>'messenger_ci' then raise exception 'Use the disposable integration database'; end if;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sa,sa||'@example.invalid','Alerts A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sb,sb||'@example.invalid','Alerts B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values
    (sc,sc||'@example.invalid','Alerts C',true) returning id into c;
  perform set_config(key_name,sa,true);
  room := lawyeon_messenger.open_channel('case','Alert preferences',array[b]);
  dm := lawyeon_messenger.open_channel('direct',null,array[b]);
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege('anon','lawyeon_messenger.notification_settings(text,boolean)','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.notification_settings(text,boolean)','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.take_push_jobs()','EXECUTE');
  assert not has_table_privilege(current_user,'lawyeon_messenger.delivery_preferences','UPDATE');
  perform lawyeon_messenger.notification_settings('all',false);
  perform set_config(key_name,sc,true);
  perform lawyeon_messenger.notification_settings('all',true);
  perform set_config(key_name,sb,true);
  assert not exists(select 1 from lawyeon_messenger.delivery_preferences where staff_id in (a,c));
  assert lawyeon_messenger.push_device('register',device,repeat('C',87),repeat('D',22));
  reset role;

  -- No account preference yet: DMs and replies to a participant notify with previews.
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'General update') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id in (a,b,c));
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(dm,a,'First DM') returning id into msg;
  select id into strict queued from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b;
  select * into strict job from lawyeon_messenger.take_push_jobs() where endpoint=device;
  assert job.event_id=queued and job.preview_sender='Alerts A' and job.preview_body='First DM';
  perform lawyeon_messenger.finish_push_job(job.event_id,job.device_id,job.lease,'ok');
  perform set_config(key_name,sb,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,b,'My thread') returning id into root;
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body) values(room,a,root,'Thread reply') returning id into msg;
  select id into strict queued from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b;
  select * into strict job from lawyeon_messenger.take_push_jobs() where endpoint=device;
  assert job.event_id=queued and job.preview_body='Thread reply';
  perform lawyeon_messenger.finish_push_job(job.event_id,job.device_id,job.lease,'ok');

  perform set_config(key_name,sb,true);
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.notification_settings('mentions',true);
  begin
    perform lawyeon_messenger.notification_settings('unknown',true);
    raise exception 'Invalid notification mode accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.notification_settings('all',null);
    raise exception 'Missing preview flag accepted';
  exception when invalid_parameter_value then null; end;
  assert exists(select 1 from lawyeon_messenger.delivery_preferences where staff_id=b and alert_mode='mentions' and show_preview);
  reset role;
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(dm,a,'No mention') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body) values(room,a,root,'@Alerts Bob') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body) values(room,a,root,'Ping @Alerts B.') returning id into msg;
  select id into strict queued from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b;
  -- A queued message must use the latest preview choice at dispatch.
  perform set_config(key_name,sb,true);
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.notification_settings('mentions',false);
  reset role;
  select * into strict job from lawyeon_messenger.take_push_jobs() where endpoint=device;
  assert job.event_id=queued and job.preview_sender is null and job.preview_body is null;
  perform lawyeon_messenger.finish_push_job(job.event_id,job.device_id,job.lease,'ok');

  -- A specific channel can override the account. Reset must remove the override.
  perform lawyeon_messenger.delivery_settings(room,'all',null,null);
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Explicit all') returning id into msg;
  select id into strict queued from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b;
  select * into strict job from lawyeon_messenger.take_push_jobs() where endpoint=device;
  assert job.event_id=queued and job.preview_sender is null and job.preview_body is null;
  perform lawyeon_messenger.finish_push_job(job.event_id,job.device_id,job.lease,'ok');
  perform set_config(key_name,sb,true);
  perform lawyeon_messenger.delivery_settings(room,'default',null,null);
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Back to mentions') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  perform set_config(key_name,sb,true);
  perform lawyeon_messenger.notification_settings('all',true);
  perform lawyeon_messenger.delivery_settings(room,'mute',null,null);
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Muted @Alerts B') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  perform set_config(key_name,sb,true);
  perform lawyeon_messenger.delivery_settings(room,'default',null,null);
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Account all') returning id into msg;
  select id into strict queued from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id in (a,c));
  select * into strict job from lawyeon_messenger.take_push_jobs() where endpoint=device;
  assert job.event_id=queued and job.preview_sender='Alerts A' and job.preview_body='Account all';
  perform lawyeon_messenger.finish_push_job(job.event_id,job.device_id,job.lease,'ok');

  -- A stricter account mode also suppresses previously queued pushes.
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,a,'Queued before mute') returning id into msg;
  assert exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  perform set_config(key_name,sb,true);
  perform lawyeon_messenger.notification_settings('mute',false);
  assert not exists(select 1 from lawyeon_messenger.take_push_jobs() where endpoint=device);
  perform set_config(key_name,sa,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(dm,a,'Muted @Alerts B') returning id into msg;
  assert not exists(select 1 from lawyeon_messenger.notification_inbox where message_id=msg and staff_id=b);
  perform set_config(key_name,sb,true);
  perform lawyeon_messenger.notification_settings('default',true);
  assert exists(select 1 from lawyeon_messenger.delivery_preferences where staff_id=a and alert_mode='all' and not show_preview);
  assert exists(select 1 from lawyeon_messenger.delivery_preferences where staff_id=c and alert_mode='all' and show_preview);

  -- The same thread can be opened in two tabs. An older acknowledgement cannot rewind it.
  select id into strict oldest from lawyeon_messenger.messages where channel_id=room and parent_id=root
    order by created_at,id limit 1;
  select id into strict latest from lawyeon_messenger.messages where channel_id=room and parent_id=root
    order by created_at desc,id desc limit 1;
  assert oldest<>latest;
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.mark_replies_read(room,root,latest);
  perform lawyeon_messenger.mark_replies_read(room,root,oldest);
  assert exists(select 1 from lawyeon_messenger.reply_reads
    where staff_id=b and channel_id=room and root_id=root and read_id=latest);
  perform set_config(key_name,sa,true);
  assert not exists(select 1 from lawyeon_messenger.reply_reads where channel_id=room and root_id=root);
  perform set_config(key_name,sc,true);
  begin
    perform lawyeon_messenger.mark_replies_read(room,root,latest);
    raise exception 'Non-member acknowledged a reply';
  exception when insufficient_privilege then null; end;
  reset role;
end $checks$;
rollback;
