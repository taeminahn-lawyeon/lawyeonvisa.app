-- Disposable PostgreSQL fixture. Account approvals, bindings and permission changes roll back.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  subject_key constant text := 'lawyeon_messenger.google_subject';
  email_key constant text := 'lawyeon_messenger.google_email';
  kim_email constant text := 'schkim@lawyeon.com';
  min_email constant text := 'jwmin@lawyeon.com';
  canonical constant text[] := array['taemin.ahn@lawyeon.com','schkim@lawyeon.com','jwmin@lawyeon.com','dhnam@lawyeon.com'];
  bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  kim_subject text := '251'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  external_subject text := '252'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  ahn uuid; kim uuid; min_id uuid; outsider uuid; root uuid; archived uuid; previous uuid; subsequent uuid; raw_room uuid;
  pair uuid; group_dm uuid; expected uuid[]; current_version bigint; result jsonb;
begin
  assert (select array_agg(nav_id order by nav_order)=array['operations','business']
    from lawyeon_messenger.channels where nav_visible and nav_parent is null);
  assert (select array_agg(nav_id order by nav_order)=array['finance','hr','infrastructure','general_affairs','assembly']
    from lawyeon_messenger.channels where nav_visible and nav_parent='operations');
  assert (select array_agg(nav_id order by nav_order)=array['inquiries','active_cases','closed_cases','sales','new_business']
    from lawyeon_messenger.channels where nav_visible and nav_parent='business');
  assert (select count(*)=12 from lawyeon_messenger.channels where nav_visible);
  select id into strict root from lawyeon_messenger.channels where nav_id='cases' and is_case_root and not nav_visible;
  assert exists(select 1 from lawyeon_messenger.channels where nav_id='center_meeting' and not nav_visible);
  assert not exists(select 1 from lawyeon_messenger.channels where nav_id='messenger_qa' and nav_visible);
  assert not exists(select 1 from lawyeon_messenger.channels c cross join lawyeon_messenger.staff s
    where c.kind<>'direct' and s.enabled and lower(s.email)=any(canonical)
      and not exists(select from lawyeon_messenger.channel_members m where (m.channel_id,m.staff_id)=(c.id,s.id) and m.can_post));
  assert not has_function_privilege('anon','lawyeon_messenger.default_channel_members()','execute');
  assert not has_function_privilege('authenticated','lawyeon_messenger.default_channel_members()','execute');
  assert not has_function_privilege('lawyeon_messenger_runtime','lawyeon_messenger.enroll_shared_channel_members()','execute');
  perform set_config(subject_key,'',true);
  set local role lawyeon_messenger_runtime;
  begin perform lawyeon_messenger.default_channel_members(); raise exception 'No actor received the default UUIDs';
  exception when insufficient_privilege then null; end;
  reset role;

  select id into strict ahn from lawyeon_messenger.staff where google_subject='30001' and lower(email)=canonical[1] and can_manage_staff;
  -- Free the two synthetic test addresses if the CI database already seeded them.
  update lawyeon_messenger.staff set email=id::text||'@example.invalid' where lower(email) in (kim_email,min_email);
  insert into lawyeon_messenger.staff(email,display_name,google_subject,enabled)
    values(external_subject||'@example.invalid','Unrelated participant',external_subject,true) returning id into outsider;
  insert into lawyeon_messenger.staff(email,display_name,enabled) values(min_email,'Later enabled employee',false) returning id into min_id;
  perform set_config(subject_key,'30001',true);
  previous:=lawyeon_messenger.open_case_channel('Before first binding',array[]::uuid[],'inquiry');
  assert exists(select 1 from lawyeon_messenger.channels where id=previous and parent_id=root and not nav_visible and case_phase='inquiry');
  archived:=lawyeon_messenger.open_case_channel('Archive access fixture',array[]::uuid[],'closed');
  select lifecycle_version into strict current_version from lawyeon_messenger.channels where id=archived;
  result:=lawyeon_messenger.change_channel_lifecycle(archived,'archive',null,current_version);
  assert result->>'archived'='true';
  pair:=lawyeon_messenger.open_channel('direct',null,array[outsider]);
  assert not exists(select from lawyeon_messenger.channel_members where staff_id=min_id and channel_id=previous);
  set local role lawyeon_messenger_runtime;
  kim:=lawyeon_messenger.approve_staff(kim_email,'Unbound approved employee',null);
  reset role;
  assert exists(select from lawyeon_messenger.staff where id=kim and google_subject is null);
  assert not exists(select from lawyeon_messenger.channels c where c.kind<>'direct' and not exists(
    select from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=kim and m.can_post));
  assert not exists(select from lawyeon_messenger.channel_members where channel_id=pair and staff_id=kim);
  update lawyeon_messenger.staff set enabled=true where id=min_id;
  assert exists(select from lawyeon_messenger.channel_members where channel_id=previous and staff_id=min_id and can_post);
  assert not exists(select from lawyeon_messenger.channel_members where channel_id=pair and staff_id=min_id);
  if not exists(select from lawyeon_messenger.staff where lower(email)=canonical[4]) then
    perform lawyeon_messenger.approve_staff(canonical[4],'Fourth approved employee',null);
  else
    update lawyeon_messenger.staff set enabled=true where lower(email)=canonical[4];
  end if;
  select array_agg(id order by id) into expected from lawyeon_messenger.staff where enabled and lower(email)=any(canonical);
  assert cardinality(expected)=4 and lawyeon_messenger.default_channel_members()=expected;

  -- Explicitly choosing two default members (including the creator) remains idempotent.
  subsequent:=lawyeon_messenger.open_case_channel('Explicit and default members',array[ahn,kim],'active');
  assert (select count(*)=4 from lawyeon_messenger.channel_members where channel_id=subsequent and staff_id=any(expected) and can_post);
  assert not exists(select from lawyeon_messenger.channel_members where channel_id=subsequent and staff_id=outsider);
  assert (select exists(select from lawyeon_messenger.channel_members where channel_id=subsequent and staff_id=bot))=
    (select exists(select from lawyeon_messenger.staff where id=bot and enabled));
  group_dm:=lawyeon_messenger.open_direct_conversation(array[outsider,kim]);
  assert (select array_agg(staff_id order by staff_id) from lawyeon_messenger.channel_members where channel_id=group_dm)=
    array(select id from unnest(array[ahn,outsider,kim]) u(id) order by id);
  assert (select array_agg(staff_id order by staff_id) from lawyeon_messenger.channel_members where channel_id=pair)=
    array(select id from unnest(array[ahn,outsider]) u(id) order by id);

  perform set_config(subject_key,kim_subject,true);
  perform set_config(email_key,kim_email,true);
  assert lawyeon_messenger.bind_identity(kim_email)=kim;
  set local role lawyeon_messenger_runtime;
  assert lawyeon_messenger.default_channel_members()=expected;
  assert lawyeon_messenger.is_member(archived,false) and not lawyeon_messenger.is_member(archived,true);
  begin
    insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(archived,kim,'Blocked archive write');
    raise exception 'Archived room allowed a write';
  exception when insufficient_privilege then null; end;
  select lifecycle_version into strict current_version from lawyeon_messenger.channels where id=previous;
  result:=lawyeon_messenger.change_channel_lifecycle(previous,'leave',null,current_version);
  assert result->>'left'='true' and not lawyeon_messenger.is_member(previous,false);
  reset role;
  update lawyeon_messenger.channel_members set can_post=false where channel_id=subsequent and staff_id=kim;
  perform set_config(subject_key,'30001',true);
  assert lawyeon_messenger.approve_staff(kim_email,'Unbound approved employee',kim_subject)=kim;
  -- A raw room insert receives only four default humans; the historical case RPC
  -- is the specific path that also adds Relo. Existing rooms keep deliberate choices.
  insert into lawyeon_messenger.channels(kind,name,created_by) values('case','Direct insert fixture',ahn) returning id into raw_room;
  assert (select array_agg(staff_id order by staff_id) from lawyeon_messenger.channel_members where channel_id=raw_room)=expected;
  perform set_config(subject_key,kim_subject,true);
  assert lawyeon_messenger.bind_identity(kim_email)=kim;
  assert not lawyeon_messenger.is_member(previous,false);
  assert lawyeon_messenger.is_member(subsequent,false) and not lawyeon_messenger.is_member(subsequent,true);
  assert lawyeon_messenger.is_member(raw_room,true) and not lawyeon_messenger.is_member(pair,false);
  assert not lawyeon_messenger.can_rename_channel(raw_room);
  assert not lawyeon_messenger.can_delete_channel(root);
end;
$checks$;
rollback;
