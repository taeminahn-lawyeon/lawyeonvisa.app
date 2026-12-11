-- Disposable database only; all stages, members, and messages in this fixture are synthetic.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key constant text:='lawyeon_messenger.google_subject';
  sb text:='241'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text:='242'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  staff_b uuid;staff_c uuid;root uuid;leaf uuid;matter uuid;already_closed uuid;legacy uuid;dm uuid;
  state jsonb; before_name text; room_version bigint; audience integer;
begin
  if to_regprocedure('lawyeon_messenger.default_channel_members()') is null then
    -- Migration 025 has its own two-level layout assertions in shared-navigation.test.sql.
    assert (select array_agg(nav_id order by nav_order)=array['operations','business','assembly']
      from lawyeon_messenger.channels where nav_id is not null and nav_parent is null);
    assert (select array_agg(nav_id order by nav_order)=array['finance','hr','infrastructure','general_affairs']
      from lawyeon_messenger.channels where nav_parent='operations');
    assert (select array_agg(nav_id order by nav_order)=array['cases','sales','new_business']
      from lawyeon_messenger.channels where nav_parent='business');
    assert (select array_agg(nav_id order by nav_order)=array['inquiries','active_cases','closed_cases']
      from lawyeon_messenger.channels where nav_parent='cases');
    assert exists(select 1 from lawyeon_messenger.channels where nav_parent='assembly' and nav_id='center_meeting');
    assert not exists(select 1 from lawyeon_messenger.channels n
      join lawyeon_messenger.channels p on p.nav_id=n.nav_parent
      join lawyeon_messenger.channels g on g.nav_id=p.nav_parent where g.nav_parent is not null);
  end if;
  select id into strict root from lawyeon_messenger.channels where nav_id='cases' and is_case_root;
  select id,name,lifecycle_version into strict leaf,before_name,room_version from lawyeon_messenger.channels where nav_id='hr';
  -- New common rooms contain exactly the four named humans who already had enabled staff accounts.
  assert not exists(select 1 from lawyeon_messenger.channel_members m join lawyeon_messenger.staff s on s.id=m.staff_id
    where m.channel_id=leaf and not (s.id='626f7400-0000-4000-8000-000000000001'::uuid
      and to_regprocedure('lawyeon_messenger.enroll_relo_channel()') is not null)
    and lower(s.email) not in ('taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com'));
  assert not exists(select 1 from lawyeon_messenger.staff s where enabled
    and lower(s.email) in ('taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com')
    and not exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=leaf and m.staff_id=s.id));
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sb,sb||'@example.invalid','Case member',true) returning id into staff_b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sc,sc||'@example.invalid','Unrelated member',true) returning id into staff_c;

  perform set_config(key,'30001',true);
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege('anon','lawyeon_messenger.set_case_phase(uuid,text,text)','EXECUTE');
  assert not has_function_privilege(current_user,'lawyeon_messenger.apply_room_lifecycle(uuid,text,uuid,bigint)','EXECUTE');
  assert lawyeon_messenger.can_rename_channel(leaf) and not lawyeon_messenger.can_delete_channel(leaf);
  state:=lawyeon_messenger.channel_lifecycle(leaf);
  assert (state->>'can_archive')::boolean=(to_regprocedure('lawyeon_messenger.archivable_navigation_leaf(uuid)') is not null)
    and state->>'can_leave'='false';
  perform lawyeon_messenger.rename_channel(leaf,'Renamed department fixture',before_name);
  assert exists(select 1 from lawyeon_messenger.channels where id=leaf and name='Renamed department fixture'
    and nav_id='hr' and nav_parent='operations' and nav_order=2);
  begin perform lawyeon_messenger.delete_channel(leaf,'Renamed department fixture'); raise exception 'Deleted a structural leaf';
  exception when insufficient_privilege then null; end;
  if to_regprocedure('lawyeon_messenger.archivable_navigation_leaf(uuid)') is null then
    begin perform lawyeon_messenger.change_channel_lifecycle(leaf,'archive',null,room_version); raise exception 'Archived a structural leaf';
    exception when insufficient_privilege then null; end;
  end if;
  begin perform lawyeon_messenger.change_channel_lifecycle(leaf,'leave',null,room_version); raise exception 'Left a structural leaf';
  exception when insufficient_privilege then null; end;
  begin perform lawyeon_messenger.matter_governance(leaf);
    -- Admins may inspect governance metadata for a shared room, but cannot place it on hold.
    perform lawyeon_messenger.set_matter_hold(leaf,true,0,'Renamed department fixture');
    raise exception 'Marked an organizational room as a client matter';
  exception when insufficient_privilege then null; end;

  matter:=lawyeon_messenger.open_case_channel('Private inquiry fixture',array[staff_b],'inquiry');
  already_closed:=lawyeon_messenger.open_case_channel('Closed fixture',array[]::uuid[],'closed');
  legacy:=lawyeon_messenger.open_channel('case','문의·수임',array[]::uuid[]);
  dm:=lawyeon_messenger.open_channel('direct',null,array[staff_b]);
  assert exists(select 1 from lawyeon_messenger.channels where id=matter and parent_id=root
    and nav_id is null and nav_parent is null and case_phase='inquiry');
  assert exists(select 1 from lawyeon_messenger.channels where id=already_closed and case_status='종결' and case_phase='closed');
  assert exists(select 1 from lawyeon_messenger.channels where id=legacy and nav_id is null and case_phase='active' and parent_id=root);
  assert exists(select 1 from lawyeon_messenger.channels where id=dm and case_phase is null and nav_id is null and nav_parent is null);
  begin perform lawyeon_messenger.set_case_phase(leaf,'closed','active'); raise exception 'Moved department into case pipeline';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.set_case_phase(dm,'closed','active'); raise exception 'Moved DM into case pipeline';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.open_case_channel('Invalid phase',array[]::uuid[],'unknown'); raise exception 'Accepted invalid phase';
  exception when invalid_parameter_value then null; end;

  perform set_config(key,sb,true);
  assert lawyeon_messenger.is_member(matter,false) and not lawyeon_messenger.is_member(root,false);
  assert not exists(select 1 from lawyeon_messenger.channels where id in (root,leaf));
  perform lawyeon_messenger.set_case_info(matter,'자료 대기','');
  assert exists(select 1 from lawyeon_messenger.channels where id=matter and case_phase='inquiry' and case_status='자료 대기');
  state:=lawyeon_messenger.set_case_phase(matter,'active','inquiry');
  assert state=jsonb_build_object('id',matter,'case_phase','active','conflict',false);
  state:=lawyeon_messenger.set_case_phase(matter,'closed','inquiry');
  assert state=jsonb_build_object('id',matter,'case_phase','active','conflict',true);
  state:=lawyeon_messenger.set_case_phase(matter,'active','inquiry');
  assert state->>'conflict'='false';
  perform lawyeon_messenger.set_case_info(matter,'종결','');
  assert exists(select 1 from lawyeon_messenger.channels where id=matter and case_phase='closed');
  perform lawyeon_messenger.set_case_phase(matter,'inquiry','closed');
  assert exists(select 1 from lawyeon_messenger.channels where id=matter and case_phase='inquiry' and case_status='진행 중');
  perform lawyeon_messenger.set_case_phase(matter,'closed','inquiry');
  perform lawyeon_messenger.set_case_info(matter,'제출 완료','');
  assert exists(select 1 from lawyeon_messenger.channels where id=matter and case_phase='active' and case_status='제출 완료');
  perform set_config(key,sc,true);
  begin perform lawyeon_messenger.set_case_phase(matter,'closed','active'); raise exception 'Leaked inaccessible case';
  exception when no_data_found then null; end;
  reset role;
  select count(*) into audience from lawyeon_messenger.channel_members where channel_id=matter;
  update lawyeon_messenger.channel_members set can_post=false where staff_id=staff_b and channel_id=matter;
  perform set_config(key,sb,true);
  set local role lawyeon_messenger_runtime;
  begin perform lawyeon_messenger.set_case_phase(matter,'closed','active'); raise exception 'Read-only member moved a case';
  exception when insufficient_privilege then null; end;
  reset role;
  assert audience=(select count(*) from lawyeon_messenger.channel_members where channel_id=matter);
  assert not exists(select 1 from lawyeon_messenger.channel_members where staff_id=staff_c and channel_id=matter);
end;
$checks$;
rollback;
