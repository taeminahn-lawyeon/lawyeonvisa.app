begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  auth_key constant text:='lawyeon_messenger.google_subject';
  peer_sub text:='9642'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  operator_id uuid; colleague uuid; room uuid; dm uuid; announcement uuid;
  trusted_root uuid; trusted_reply uuid; delegated_root uuid; delegated_reply uuid; legacy uuid;
  peer_post uuid; dm_legacy uuid; ref uuid; result jsonb; original jsonb; current_state jsonb;
  operator_root uuid; hidden_reply uuid; audit_count int;
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  assert not has_function_privilege('authenticated','lawyeon_messenger.can_edit_relo(uuid)','EXECUTE');
  assert not has_function_privilege('anon','lawyeon_messenger.can_edit_relo(uuid)','EXECUTE');
  assert has_function_privilege('lawyeon_messenger_runtime','lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)','EXECUTE');
  assert not has_function_privilege('anon','lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)','EXECUTE');
  assert not has_function_privilege('service_role','lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)','EXECUTE');
  assert not has_table_privilege('lawyeon_messenger_runtime','lawyeon_messenger.messages','UPDATE');
  perform set_config(auth_key,'30001',true);
  operator_id:=lawyeon_messenger.actor();
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(peer_sub,peer_sub||'@example.invalid','Edit fixture colleague',true) returning id into colleague;
  room:=lawyeon_messenger.open_channel('case','Relo edit fixture',array[colleague]);
  dm:=lawyeon_messenger.open_direct_conversation(array[colleague]);
  select id into strict announcement from lawyeon_messenger.channels where kind='announcement' and nav_id='assembly';
  assert lawyeon_messenger.can_edit_relo(announcement);
  trusted_root:=lawyeon_messenger.post_relo(room,'Trusted original',null,null);
  trusted_reply:=lawyeon_messenger.post_relo(room,'Trusted reply',trusted_root,gen_random_uuid());
  result:=lawyeon_messenger.post_delegated_relo_message(room,null,'Delegated original',gen_random_uuid(),false,
    array['original.txt'],array[convert_to('original bytes','utf8')]);
  delegated_root:=(result->>'id')::uuid;
  result:=lawyeon_messenger.post_delegated_relo_reply(room,trusted_root,'Delegated reply',gen_random_uuid(),false,'{}','{}');
  delegated_reply:=(result->>'id')::uuid;
  -- Schema 001 recorded the human actor and the separately selected visible Relo author.
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body)
    values(room,colleague,'relo','Historical attributed text') returning id into legacy;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body)
    values(dm,colleague,'relo','Historical private message') returning id into dm_legacy;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,colleague,'Colleague as self') returning id into peer_post;
  set local role lawyeon_messenger_runtime;
  foreach ref in array array[trusted_root,trusted_reply,delegated_root,delegated_reply,legacy] loop
    select jsonb_build_array(actor_id,display_author,delegated_by,parent_id,request_id,created_at)
      into strict original from lawyeon_messenger.messages where id=ref;
    perform lawyeon_messenger.edit_workspace_message(room,ref,'  Updated  ',0);
    select jsonb_build_array(actor_id,display_author,delegated_by,parent_id,request_id,created_at)
      into strict current_state from lawyeon_messenger.messages where id=ref and body='Updated' and revision=1 and edited_at is not null;
    assert current_state=original and lawyeon_messenger.visible_author(room,ref)='Relo';
    begin
      perform lawyeon_messenger.edit_workspace_message(room,ref,'Stale edit',0);
      raise exception 'Stale revision applied';
    exception when unique_violation then null; end;
    begin
      perform lawyeon_messenger.change_message(room,ref,'delete',null,1,null);
      raise exception 'Editing permission also allowed deletion';
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    perform lawyeon_messenger.change_message(room,trusted_root,'edit','Legacy endpoint',1,null);
    raise exception 'Legacy edit RPC gained delegated authority';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.edit_workspace_message(room,trusted_reply,'',1);
    raise exception 'Empty text accepted without a file';
  exception when invalid_parameter_value then null; end;
  perform lawyeon_messenger.edit_workspace_message(room,delegated_root,'',1);
  assert exists(select from lawyeon_messenger.messages where id=delegated_root and revision=2 and attachment_only);
  assert exists(select from lawyeon_messenger.message_files where message_id=delegated_root and name='original.txt'
    and checksum=sha256(convert_to('original bytes','utf8')));
  begin
    perform lawyeon_messenger.edit_workspace_message(dm,dm_legacy,'Outside shared channels',0);
    raise exception 'Delegated edit succeeded in a DM';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.edit_workspace_message(room,peer_post,'Not my post',0);
    raise exception 'Operator edited another staff author';
  exception when insufficient_privilege then null; end;
  perform set_config(auth_key,peer_sub,true);
  assert lawyeon_messenger.is_member(room,true) and not lawyeon_messenger.can_edit_relo(room);
  perform lawyeon_messenger.edit_workspace_message(room,peer_post,'Own corrected post',0);
  assert exists(select from lawyeon_messenger.messages where id=peer_post and body='Own corrected post'
    and revision=1 and actor_id=colleague and display_author='staff');
  begin
    perform lawyeon_messenger.edit_workspace_message(room,legacy,'Wrong operator',1);
    raise exception 'Non-operator edited a Relo message whose legacy actor matched';
  exception when insufficient_privilege then null; end;
  perform set_config(auth_key,'30001',true);
  perform lawyeon_messenger.set_matter_hold(room,true,0,'Relo edit fixture');
  assert not lawyeon_messenger.can_edit_relo(room);
  begin
    perform lawyeon_messenger.edit_workspace_message(room,trusted_root,'Held post',1);
    raise exception 'Held message was edited';
  exception when insufficient_privilege then null; end;
  perform lawyeon_messenger.set_matter_hold(room,false,1,'Relo edit fixture');
  reset role;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=room and staff_id=bot;
  assert not lawyeon_messenger.can_edit_relo(room);
  begin
    perform lawyeon_messenger.edit_workspace_message(room,trusted_root,'Revoked room',1);
    raise exception 'Revoked Relo posting grant ignored';
  exception when insufficient_privilege then null; end;
  update lawyeon_messenger.channel_members set can_post=true where channel_id=room and staff_id=bot;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(room,operator_id,'Own thread') returning id into operator_root;
  hidden_reply:=lawyeon_messenger.post_relo(room,'Hide when parent is removed',operator_root,gen_random_uuid());
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.change_message(room,operator_root,'delete',null,0,null);
  begin
    perform lawyeon_messenger.edit_workspace_message(room,hidden_reply,'Restore by editing',1);
    raise exception 'A hidden reply became editable';
  exception when no_data_found then null; end;
  perform lawyeon_messenger.purge_deleted_message(room,operator_root,1);
  reset role;
  assert not exists(select from lawyeon_messenger.messages where id in (operator_root,hidden_reply));
  select count(*) into audit_count from lawyeon_messenger.governance_audit where event='relo_message_edited'
    and actor_id=operator_id and channel_id=room;
  assert audit_count=6;
  assert (select count(*)=2 from lawyeon_messenger.governance_audit where event='relo_message_edited' and subject_id=delegated_root);
end;
$checks$;
rollback;
