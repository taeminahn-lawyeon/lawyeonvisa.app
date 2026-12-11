-- Synthetic disposable data. The admin's purge is rolled back with the fixture.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  subj constant text:='lawyeon_messenger.google_subject';
  other_sub text:='341'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  outsider_sub text:='342'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  manager uuid; other uuid; outsider uuid; room uuid; dm uuid; private_dm uuid;
  root uuid; child uuid; retained uuid; reply uuid; attachment_id uuid; forwarded uuid; notice uuid; dm_post uuid;
  result jsonb; initial_read timestamptz; ticket bigint;
begin
  if current_database()<>'messenger_ci' then raise exception 'Use the disposable integration database'; end if;
  assert not has_function_privilege('anon','lawyeon_messenger.deleted_messages(uuid,timestamptz,uuid)','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.purge_deleted_message(uuid,uuid,integer)','EXECUTE');
  assert not has_function_privilege('lawyeon_messenger_runtime','lawyeon_messenger.live_root(uuid,uuid)','EXECUTE');
  assert not has_table_privilege('lawyeon_messenger_runtime','lawyeon_messenger.messages','DELETE');
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(other_sub,other_sub||'@example.invalid','Thread colleague',true) returning id into other;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(outsider_sub,outsider_sub||'@example.invalid','Private peer',true) returning id into outsider;
  perform set_config(subj,other_sub,true);
  private_dm:=lawyeon_messenger.open_direct_conversation(array[outsider]);
  perform set_config(subj,'30001',true);
  manager:=lawyeon_messenger.actor();
  room:=lawyeon_messenger.open_case_channel('Thread removal',array[other],'active');
  dm:=lawyeon_messenger.open_direct_conversation(array[other]);
  perform lawyeon_messenger.notification_settings('all',true);
  perform lawyeon_messenger.push_device('register','https://fcm.googleapis.com/fcm/send/'||gen_random_uuid()::text,repeat('Y',87),repeat('W',22));
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,manager,'Surviving message') returning id into retained;
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body) values(room,manager,retained,'One reply') returning id into reply;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,manager,'Original') returning id into root;
  perform set_config(subj,other_sub,true);
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body)
    values(room,other,root,'Sensitive response') returning id,created_at into child,initial_read;
  insert into lawyeon_messenger.message_files(channel_id,message_id,position,name,bytes)
    values(room,child,0,'confidential.txt',convert_to('Attachment','UTF8')) returning id into attachment_id;
  select id into strict notice from lawyeon_messenger.notification_inbox where staff_id=manager and message_id=child;
  assert exists(select from lawyeon_messenger.push_jobs where event_id=notice);
  perform set_config(subj,'30001',true);
  forwarded:=lawyeon_messenger.forward_message(room,child,dm,'Check',gen_random_uuid());
  set local role lawyeon_messenger_runtime;
  insert into lawyeon_messenger.channel_reads(channel_id,staff_id,read_id,read_at) values(room,manager,child,initial_read);
  perform lawyeon_messenger.mark_replies_read(room,retained,reply);
  perform lawyeon_messenger.change_message(room,child,'save',null,null,true);
  perform lawyeon_messenger.change_message(room,root,'edit','Edited original',0,null);
  perform lawyeon_messenger.change_message(room,root,'delete',null,1,null);
  perform lawyeon_messenger.change_message(room,reply,'delete',null,0,null);
  assert not exists(select from lawyeon_messenger.messages where id in (root,child,reply));
  assert exists(select from lawyeon_messenger.messages where id=retained);
  assert not exists(select from lawyeon_messenger.message_saves where message_id=child);
  assert not exists(select from lawyeon_messenger.message_files where id=attachment_id);
  assert not exists(select from lawyeon_messenger.notification_inbox where id=notice);
  assert (select preview->>'available'='false' from lawyeon_messenger.forward_previews(array[forwarded]));
  result:=lawyeon_messenger.deleted_messages(room,null,null);
  assert jsonb_array_length(result->'items')=2 and result->>'held'='false' and result->>'next' is null;
  assert exists(select from jsonb_array_elements(result->'items') entry where entry->>'id'=root::text
    and entry->>'replies'='1' and entry->>'files'='1' and entry->>'revision'='2');
  assert result::text not like '%Sensitive response%' and result::text not like '%confidential.txt%';
  begin
    perform lawyeon_messenger.purge_deleted_message(room,retained,0);
    raise exception 'Purged a live message';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.purge_deleted_message(room,child,1);
    raise exception 'Child purged separately under deleted parent';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.purge_deleted_message(room,root,1);
    raise exception 'Purged using a stale revision';
  exception when unique_violation then null; end;
  begin
    perform lawyeon_messenger.deleted_messages(private_dm,null,null);
    raise exception 'Admin saw an unrelated DM';
  exception when insufficient_privilege then null; end;
  perform set_config(subj,other_sub,true);
  begin
    perform lawyeon_messenger.purge_deleted_message(room,root,2);
    raise exception 'Ordinary member purged a message';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.deleted_messages(room,null,null);
    raise exception 'Ordinary member read private deletion metadata';
  exception when insufficient_privilege then null; end;
  reset role;
  assert not exists(select from lawyeon_messenger.take_push_jobs() where event_id=notice);
  assert exists(select from lawyeon_messenger.messages where id=child and body='Sensitive response' and deleted_at is not null);
  assert exists(select from lawyeon_messenger.message_files where id=attachment_id);
  begin
    insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body) values(room,other,root,'Late reply');
    raise exception 'Posted under a removed message';
  exception when no_data_found then null; end;
  perform set_config(subj,'30001',true);
  ticket:=(lawyeon_messenger.begin_matter_export(room)->>'ticket')::bigint;
  assert lawyeon_messenger.matter_export_page(room,ticket,null)::text not like '%Sensitive response%';
  perform lawyeon_messenger.set_matter_hold(room,true,0,'Thread removal');
  assert lawyeon_messenger.deleted_messages(room,null,null)->>'held'='true';
  begin
    perform lawyeon_messenger.purge_deleted_message(room,root,2);
    raise exception 'Held record purged';
  exception when insufficient_privilege then null; end;
  perform lawyeon_messenger.set_matter_hold(room,false,1,'Thread removal');
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.purge_deleted_message(room,root,2);
  perform lawyeon_messenger.purge_deleted_message(room,reply,1);
  assert exists(select from lawyeon_messenger.channel_reads where channel_id=room and read_at=initial_read and read_id=child);
  assert exists(select from lawyeon_messenger.reply_reads where root_id=retained and read_id=reply);
  reset role;
  assert exists(select from lawyeon_messenger.messages where id=retained);
  assert not exists(select from lawyeon_messenger.messages where id in (root,child,reply));
  assert not exists(select from lawyeon_messenger.message_files where id=attachment_id);
  assert exists(select from lawyeon_messenger.attachment_jobs where file_id=attachment_id and removing);
  assert exists(select from lawyeon_messenger.governance_audit where event='message_purged' and actor_id=manager and subject_id=root);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(dm,manager,'Own DM') returning id into dm_post;
  perform lawyeon_messenger.change_message(dm,dm_post,'delete',null,0,null);
  perform lawyeon_messenger.purge_deleted_message(dm,dm_post,1);
  assert not exists(select from lawyeon_messenger.messages where id=dm_post);
end;
$checks$;
rollback;
