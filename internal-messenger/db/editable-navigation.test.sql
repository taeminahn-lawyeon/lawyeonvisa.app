-- Disposable DB only. Includes ordering, rollback on invalid moves, and private-room boundaries.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  subject_key constant text := 'lawyeon_messenger.google_subject';
  create_sig constant text := 'lawyeon_messenger.create_navigation_channel(text,uuid,uuid,bigint,uuid)';
  move_sig constant text := 'lawyeon_messenger.move_navigation_channel(uuid,uuid,uuid,bigint)';
  approved constant text[] := array['taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com'];
  subject_b text := '261'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  subject_c text := '262'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  staff_b uuid; staff_c uuid; admin_id uuid; desired_members uuid[]; address text;
  operations uuid; business uuid; finance uuid; sales uuid; inquiry uuid; case_root uuid;
  old_case uuid; private_pair uuid; admin_pair uuid; unknown uuid := gen_random_uuid();
  new_root uuid; child_one uuid; child_two uuid; grandchild uuid; root_key text; phase_label text;
  req uuid := gen_random_uuid(); second_req uuid := gen_random_uuid();
  state jsonb; result jsonb; v bigint; base bigint;
begin
  select id into strict operations from lawyeon_messenger.channels where nav_id='operations';
  select id into strict business from lawyeon_messenger.channels where nav_id='business';
  select id into strict finance from lawyeon_messenger.channels where nav_id='finance';
  select id into strict sales from lawyeon_messenger.channels where nav_id='sales';
  select id,name into strict inquiry,phase_label from lawyeon_messenger.channels where nav_id='inquiries';
  select id into strict case_root from lawyeon_messenger.channels where nav_id='cases' and not nav_visible;
  assert (select array_agg(nav_id order by nav_order)=array['operations','business']
    from lawyeon_messenger.channels where nav_visible and nav_parent is null);
  assert (select array_agg(nav_id order by nav_order)=array['finance','hr','infrastructure','general_affairs','assembly']
    from lawyeon_messenger.channels where nav_visible and nav_parent='operations');
  assert (select array_agg(nav_id order by nav_order)=array['inquiries','active_cases','closed_cases','sales','new_business']
    from lawyeon_messenger.channels where nav_visible and nav_parent='business');
  assert not has_function_privilege('anon',create_sig,'EXECUTE') and not has_function_privilege('authenticated',move_sig,'EXECUTE');
  -- Even a direct write from the fixture owner must pass through the navigation RPC.
  begin
    update lawyeon_messenger.channels set nav_order=nav_order+50 where id=operations;
    raise exception 'Edited a menu slot without the navigation transaction guard';
  exception when insufficient_privilege then null; end;
  perform set_config(subject_key,'',true);
  set local role lawyeon_messenger_runtime;
  begin perform lawyeon_messenger.navigation_state(); raise exception 'Returned the topology to an unbound account';
  exception when insufficient_privilege then null; end;
  reset role;

  select id into strict admin_id from lawyeon_messenger.staff where google_subject='30001' and can_manage_staff;
  perform set_config(subject_key,'30001',true);
  foreach address in array approved loop
    if not exists(select from lawyeon_messenger.staff where lower(email)=address) then
      perform lawyeon_messenger.approve_staff(address,'Navigation fixture member',null);
    else
      update lawyeon_messenger.staff set enabled=true where lower(email)=address and not enabled;
    end if;
  end loop;
  desired_members:=lawyeon_messenger.default_channel_members();
  assert cardinality(desired_members)=4;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_b,subject_b||'@example.invalid','Synthetic colleague',true) returning id into staff_b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_c,subject_c||'@example.invalid','Private DM participant',true) returning id into staff_c;
  perform set_config(subject_key,subject_b,true);
  private_pair:=lawyeon_messenger.open_channel('direct',null,array[staff_c]);
  set local role lawyeon_messenger_runtime;
  state:=lawyeon_messenger.navigation_state();
  assert not (state->>'can_manage')::boolean and state->>'version' is null;
  begin perform lawyeon_messenger.create_navigation_channel('Unauthorized',null,null,0,gen_random_uuid()); raise exception 'Colleague created an org channel';
  exception when insufficient_privilege then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(inquiry,null,null,0); raise exception 'Colleague moved a channel';
  exception when insufficient_privilege then null; end;

  perform set_config(subject_key,'30001',true);
  old_case:=lawyeon_messenger.open_case_channel('Case stored below the hidden root',array[]::uuid[],'inquiry');
  admin_pair:=lawyeon_messenger.open_channel('direct',null,array[staff_b]);
  state:=lawyeon_messenger.navigation_state();
  assert (state->>'can_manage')::boolean;
  base:=(state->>'version')::bigint;
  result:=lawyeon_messenger.create_navigation_channel('Temporary department fixture',null,operations,base,req);
  new_root:=(result->>'id')::uuid; root_key:=result->>'nav_id'; v:=(result->>'version')::bigint;
  assert new_root is not null and root_key is not null and v>base and result->>'changed'='true' and result->>'conflict'='false';
  assert (select array_agg(id order by nav_order)=array[new_root,operations,business]
    from lawyeon_messenger.channels where nav_visible and nav_parent is null);
  assert exists(select from lawyeon_messenger.channels where id=new_root and kind='case' and case_phase is null and not is_case_root);
  -- Inspect the actual membership rows with the DB owner; runtime visibility alone could hide accidental extra members.
  reset role;
  assert (select array_agg(staff_id order by staff_id) from lawyeon_messenger.channel_members where channel_id=new_root)=desired_members;
  assert not exists(select from lawyeon_messenger.channel_members where channel_id=new_root and not can_post);
  set local role lawyeon_messenger_runtime;
  result:=lawyeon_messenger.create_navigation_channel('Temporary department fixture',null,operations,base,req);
  assert (result->>'id')::uuid=new_root and result->>'conflict'='false' and (lawyeon_messenger.navigation_state()->>'version')::bigint=v;
  begin perform lawyeon_messenger.create_navigation_channel('Different replay payload',null,operations,base,req); raise exception 'Token reused for a different create';
  exception when unique_violation then null; end;
  begin perform lawyeon_messenger.create_navigation_channel('Temporary department fixture',null,null,v,gen_random_uuid()); raise exception 'Duplicate sibling name accepted';
  exception when unique_violation then null; end;
  result:=lawyeon_messenger.create_navigation_channel('Stale create',null,null,base,gen_random_uuid());
  assert result->>'conflict'='true' and result->>'changed'='false' and (result->>'version')::bigint=v;
  assert not exists(select from lawyeon_messenger.channels where name='Stale create');

  result:=lawyeon_messenger.create_navigation_channel('Child one fixture',new_root,null,v,gen_random_uuid());
  child_one:=(result->>'id')::uuid; v:=(result->>'version')::bigint;
  result:=lawyeon_messenger.create_navigation_channel('Child two fixture',new_root,child_one,v,second_req);
  child_two:=(result->>'id')::uuid; v:=(result->>'version')::bigint;
  assert (select array_agg(id order by nav_order)=array[child_two,child_one]
    from lawyeon_messenger.channels where nav_visible and nav_parent=root_key);
  result:=lawyeon_messenger.create_navigation_channel('Grandchild fixture',child_one,null,v,gen_random_uuid());
  grandchild:=(result->>'id')::uuid; v:=(result->>'version')::bigint;
  begin perform lawyeon_messenger.create_navigation_channel('Fourth level fixture',grandchild,null,v,gen_random_uuid()); raise exception 'Created a fourth menu level';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(new_root,grandchild,null,v); raise exception 'Created a cycle';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(child_one,finance,null,v); raise exception 'Moved a grandchild to level four';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(child_two,business,finance,v); raise exception 'Accepted a before-marker from another parent';
  exception when invalid_parameter_value then null; end;
  assert not exists(select from lawyeon_messenger.channels where name='Fourth level fixture');
  assert (lawyeon_messenger.navigation_state()->>'version')::bigint=v;
  assert (select array_agg(id order by nav_order)=array[child_two,child_one]
    from lawyeon_messenger.channels where nav_visible and nav_parent=root_key);

  result:=lawyeon_messenger.move_navigation_channel(child_two,business,sales,v);
  assert result->>'changed'='true' and result->>'conflict'='false'; v:=(result->>'version')::bigint;
  assert (select array_agg(id order by nav_order)=array[child_two,sales] from lawyeon_messenger.channels
    where nav_parent='business' and id in (child_two,sales));
  result:=lawyeon_messenger.move_navigation_channel(child_two,null,operations,base);
  assert result->>'conflict'='true' and result->>'changed'='false' and (result->>'version')::bigint=v;
  assert exists(select from lawyeon_messenger.channels where id=child_two and nav_parent='business');
  result:=lawyeon_messenger.move_navigation_channel(child_two,null,operations,v); v:=(result->>'version')::bigint;
  assert (select array_agg(id order by nav_order)=array[new_root,child_two,operations,business]
    from lawyeon_messenger.channels where nav_visible and nav_parent is null);
  result:=lawyeon_messenger.move_navigation_channel(child_two,new_root,child_one,v); v:=(result->>'version')::bigint;
  result:=lawyeon_messenger.move_navigation_channel(child_one,new_root,child_two,v); v:=(result->>'version')::bigint;
  assert (select array_agg(id order by nav_order)=array[child_one,child_two]
    from lawyeon_messenger.channels where nav_visible and nav_parent=root_key);
  assert exists(select from lawyeon_messenger.channels c join lawyeon_messenger.channels p on p.nav_id=c.nav_parent
    where c.id=grandchild and p.id=child_one);

  begin perform lawyeon_messenger.move_navigation_channel(unknown,null,null,v); raise exception 'Moved an unknown channel';
  exception when no_data_found then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(private_pair,null,null,v); raise exception 'Leaked inaccessible DM';
  exception when no_data_found then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(admin_pair,null,null,v); raise exception 'Put an accessible DM in the shared tree';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(old_case,null,null,v); raise exception 'Put a client room in the shared tree';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(case_root,null,null,v); raise exception 'Exposed the hidden cases root';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.create_navigation_channel('Invalid parent fixture',old_case,null,v,gen_random_uuid()); raise exception 'Client room accepted as a parent';
  exception when invalid_parameter_value then null; end;
  assert (lawyeon_messenger.navigation_state()->>'version')::bigint=v;

  -- Default phase channels remain editable as menu nodes. Matter classification keeps
  -- referring to the same IDs and stable keys, independent of the placement or label.
  result:=lawyeon_messenger.move_navigation_channel(inquiry,new_root,null,v);
  assert result->>'conflict'='false' and exists(select from lawyeon_messenger.channels
    where id=inquiry and nav_id='inquiries' and nav_parent=root_key);
  result:=lawyeon_messenger.rename_channel(inquiry,'Renamed phase fixture',phase_label);
  assert result->>'conflict'='false';
  assert exists(select from lawyeon_messenger.channels where id=inquiry and name='Renamed phase fixture' and nav_id='inquiries' and nav_parent=root_key);
  assert exists(select from lawyeon_messenger.channels where id=old_case and parent_id=case_root and case_phase='inquiry' and not nav_visible);
  -- An ordinary joined room member also lacks rename and move authority.
  perform lawyeon_messenger.add_case_members(new_root,array[staff_b]);
  perform set_config(subject_key,subject_b,true);
  assert lawyeon_messenger.is_member(new_root,false);
  begin perform lawyeon_messenger.rename_channel(new_root,'Wrong author','Temporary department fixture'); raise exception 'Ordinary member renamed the menu';
  exception when insufficient_privilege then null; end;
  begin perform lawyeon_messenger.move_navigation_channel(new_root,business,null,v); raise exception 'Ordinary joined member moved the menu';
  exception when insufficient_privilege then null; end;
  perform set_config(subject_key,'30001',true);
  assert not lawyeon_messenger.can_delete_channel(inquiry) and not lawyeon_messenger.can_delete_channel(new_root);
  begin perform lawyeon_messenger.delete_channel(inquiry,'Renamed phase fixture'); raise exception 'Removed a default phase bucket';
  exception when insufficient_privilege then null; end;
  begin perform lawyeon_messenger.delete_channel(new_root,'Temporary department fixture'); raise exception 'Removed a parent with children';
  exception when insufficient_privilege then null; end;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(grandchild,admin_id,'Retained custom channel history');
  assert not lawyeon_messenger.can_delete_channel(grandchild);
  begin perform lawyeon_messenger.delete_channel(grandchild,'Grandchild fixture'); raise exception 'Removed a populated custom channel';
  exception when insufficient_privilege then null; end;
  v:=(lawyeon_messenger.navigation_state()->>'version')::bigint;
  assert lawyeon_messenger.can_delete_channel(child_two);
  result:=lawyeon_messenger.delete_channel(child_two,'Child two fixture');
  assert result->>'deleted'='true' and (lawyeon_messenger.navigation_state()->>'version')::bigint>v;
  assert not exists(select from lawyeon_messenger.channels where id=child_two);
  begin perform lawyeon_messenger.create_navigation_channel('Child two fixture',new_root,child_one,base,second_req); raise exception 'Recreated a deleted token';
  exception when no_data_found then null; end;
  reset role;
end;
$checks$;
rollback;
