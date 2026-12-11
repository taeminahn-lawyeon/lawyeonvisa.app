-- Disposable fixture. Existing case lifecycle, hold and removal checks also run on 036.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key constant text:='lawyeon_messenger.google_subject';
  personal_subject text:='361'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  admin_id uuid; colleague uuid; leaf uuid; protected_id uuid; folder uuid; child_id uuid; original uuid;
  state jsonb; revision bigint; room_version bigint; members_before uuid[];
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  perform set_config(key,'30001',true);
  select id into strict admin_id from lawyeon_messenger.staff where google_subject='30001' and can_manage_staff;
  select id into strict leaf from lawyeon_messenger.channels where nav_id='hr';
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(personal_subject,personal_subject||'@example.invalid','Archive member',true) returning id into colleague;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post) values(leaf,colleague,true);
  original:=lawyeon_messenger.post_relo(leaf,'Keep this history',null,gen_random_uuid());
  select array_agg(staff_id order by staff_id) into members_before from lawyeon_messenger.channel_members where channel_id=leaf;
  begin
    update lawyeon_messenger.channels set archived_at=clock_timestamp(),archived_by=admin_id where id=leaf;
    raise exception 'Archived a navigation room outside the lifecycle transaction';
  exception when insufficient_privilege then null; end;

  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege(current_user,'lawyeon_messenger.archivable_navigation_leaf(uuid)','EXECUTE');
  revision:=(lawyeon_messenger.navigation_state()->>'version')::bigint;
  for protected_id in select id from lawyeon_messenger.channels where nav_id in
      ('operations','business','assembly','cases','inquiries','active_cases','closed_cases','center_meeting') loop
    state:=lawyeon_messenger.channel_lifecycle(protected_id);
    assert state->>'can_archive'='false' and state->>'can_unarchive'='false';
    begin
      perform lawyeon_messenger.change_channel_lifecycle(protected_id,'archive',null,(state->>'version')::bigint);
      raise exception 'Archived a parent or reserved channel';
    exception when insufficient_privilege then null; end;
  end loop;
  state:=lawyeon_messenger.channel_lifecycle(leaf);
  assert state->>'can_archive'='true' and state->>'can_leave'='false' and state->>'can_remove_members'='true';
  room_version:=(state->>'version')::bigint;
  perform set_config(key,personal_subject,true);
  assert lawyeon_messenger.channel_lifecycle(leaf)->>'can_archive'='false';
  begin
    perform lawyeon_messenger.change_channel_lifecycle(leaf,'archive',null,room_version);
    raise exception 'A member archived the shared channel';
  exception when insufficient_privilege then null; end;
  perform set_config(key,'30001',true);
  state:=lawyeon_messenger.change_channel_lifecycle(leaf,'archive',null,room_version);
  assert state->>'changed'='true' and state->>'archived'='true' and state->>'can_unarchive'='true';
  assert lawyeon_messenger.is_member(leaf,false) and not lawyeon_messenger.is_member(leaf,true);
  state:=lawyeon_messenger.change_channel_lifecycle(leaf,'archive',null,room_version);
  assert state->>'changed'='false' and state->>'conflict'='false';
  state:=lawyeon_messenger.change_channel_lifecycle(leaf,'unarchive',null,room_version);
  assert state->>'conflict'='true' and state->>'archived'='true';
  assert (lawyeon_messenger.navigation_state()->>'version')::bigint=revision+1;
  begin
    perform lawyeon_messenger.create_navigation_channel('Invalid child',leaf,null,revision+1,gen_random_uuid());
    raise exception 'Created a child under an archived channel';
  exception when invalid_parameter_value then null; end;
  begin
    perform lawyeon_messenger.move_navigation_channel(leaf,null,null,revision+1);
    raise exception 'Dragged an archived channel';
  exception when invalid_parameter_value then null; end;
  perform set_config(key,personal_subject,true);
  assert lawyeon_messenger.channel_lifecycle(leaf)->>'can_unarchive'='false';
  assert exists(select 1 from lawyeon_messenger.messages where id=original and channel_id=leaf);
  assert lawyeon_messenger.is_member(leaf,false) and not lawyeon_messenger.is_member(leaf,true);
  begin
    perform lawyeon_messenger.change_channel_lifecycle(leaf,'unarchive',null,(state->>'version')::bigint);
    raise exception 'A member restored the shared channel';
  exception when insufficient_privilege then null; end;
  perform set_config(key,'30001',true);
  reset role;
  begin
    update lawyeon_messenger.channels set archived_at=null,archived_by=null where id=leaf;
    raise exception 'Restored a navigation room outside the lifecycle transaction';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.post_relo(leaf,'Blocked write',null,gen_random_uuid());
    raise exception 'Relo posted into archived history';
  exception when insufficient_privilege then null; end;
  set local role lawyeon_messenger_runtime;
  state:=lawyeon_messenger.change_channel_lifecycle(leaf,'unarchive',null,(state->>'version')::bigint);
  assert state->>'changed'='true' and state->>'archived'='false' and lawyeon_messenger.is_member(leaf,true);
  assert exists(select 1 from lawyeon_messenger.channels where id=leaf and nav_parent='operations' and nav_order=2);
  assert (lawyeon_messenger.navigation_state()->>'version')::bigint=revision+2;

  -- A custom parent stays protected while its child is active or in the archive.
  state:=lawyeon_messenger.create_navigation_channel('Archive parent',null,null,revision+2,gen_random_uuid());
  folder:=(state->>'id')::uuid;
  state:=lawyeon_messenger.create_navigation_channel('Archive child',folder,null,revision+3,gen_random_uuid());
  child_id:=(state->>'id')::uuid;
  assert lawyeon_messenger.channel_lifecycle(folder)->>'can_archive'='false';
  room_version:=(lawyeon_messenger.channel_lifecycle(child_id)->>'version')::bigint;
  state:=lawyeon_messenger.change_channel_lifecycle(child_id,'archive',null,room_version);
  assert state->>'archived'='true' and state->>'can_unarchive'='true';
  begin
    perform lawyeon_messenger.change_channel_lifecycle(folder,'archive',null,
      (lawyeon_messenger.channel_lifecycle(folder)->>'version')::bigint);
    raise exception 'Archived the parent of an archived child';
  exception when insufficient_privilege then null; end;
  state:=lawyeon_messenger.change_channel_lifecycle(child_id,'unarchive',null,(state->>'version')::bigint);
  assert state->>'archived'='false' and lawyeon_messenger.is_member(child_id,true);
  reset role;
  assert members_before=(select array_agg(staff_id order by staff_id) from lawyeon_messenger.channel_members where channel_id=leaf);
  assert (select array_agg(event order by id)=array['room_archived','room_unarchived']
    from lawyeon_messenger.governance_audit where channel_id=leaf and event in ('room_archived','room_unarchived'));
  assert (select editing_xid is null from lawyeon_messenger.navigation_revision);
end;
$checks$;
rollback;
