-- Disposable database only. Flush deferred triggers before rolling back all fixtures.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  subject_key constant text := 'lawyeon_messenger.google_subject';
  subject_b text := '331'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  subject_c text := '332'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  b uuid; c uuid; pair uuid; group_dm uuid; org_room uuid; matter uuid; restricted uuid; disabled_room uuid;
  revision bigint;
begin
  if current_database()<>'messenger_ci' then raise exception 'Use the disposable integration database'; end if;
  assert not has_function_privilege('lawyeon_messenger_runtime','lawyeon_messenger.enroll_relo_channel()','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.enroll_relo_channel()','EXECUTE');
  assert exists(select from lawyeon_messenger.staff where id=bot and enabled);
  assert not exists(select from lawyeon_messenger.channels ch where ch.kind in ('case','announcement')
    and not exists(select from lawyeon_messenger.channel_members m where m.channel_id=ch.id and m.staff_id=bot));
  assert not exists(select from lawyeon_messenger.channel_members m join lawyeon_messenger.channels ch on ch.id=m.channel_id
    where ch.kind='direct' and m.staff_id=bot);

  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_b,subject_b||'@example.invalid','Relo test colleague B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_c,subject_c||'@example.invalid','Relo test colleague C',true) returning id into c;
  perform set_config(subject_key,'30001',true);
  assert not (bot=any(lawyeon_messenger.default_channel_members()));
  revision:=(lawyeon_messenger.navigation_state()->>'version')::bigint;
  org_room:=(lawyeon_messenger.create_navigation_channel('Relo participation',null,null,revision,gen_random_uuid())->>'id')::uuid;
  matter:=lawyeon_messenger.open_case_channel('Relo case',array[b],'active');
  pair:=lawyeon_messenger.open_direct_conversation(array[b]);
  group_dm:=lawyeon_messenger.open_direct_conversation(array[b,c]);
  insert into lawyeon_messenger.channels(kind,name,created_by)
    values('case','Existing read-only grant',lawyeon_messenger.actor()) returning id into restricted;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post) values(restricted,bot,false);

  set constraints lawyeon_messenger.enroll_relo_channel immediate;
  assert (select count(*)=2 from lawyeon_messenger.channel_members where staff_id=bot and channel_id in (org_room,matter) and can_post);
  assert (select not can_post from lawyeon_messenger.channel_members where channel_id=restricted and staff_id=bot);
  assert not exists(select from lawyeon_messenger.channel_members where channel_id in (pair,group_dm) and staff_id=bot);
  assert exists(select from jsonb_array_elements(lawyeon_messenger.channel_info(org_room)->'members') person
    where person->>'id'=bot::text);
  assert lawyeon_messenger.can_reply_as_relo(org_room);
  assert not lawyeon_messenger.can_reply_as_relo(pair) and not lawyeon_messenger.can_reply_as_relo(group_dm);
  perform set_config(subject_key,subject_b,true);
  assert lawyeon_messenger.is_member(matter,true) and not lawyeon_messenger.can_reply_as_relo(matter);
  assert not lawyeon_messenger.is_member(org_room,false);

  update lawyeon_messenger.staff set enabled=false where id=bot;
  insert into lawyeon_messenger.channels(kind,name,created_by)
    values('case','Disabled bot',lawyeon_messenger.actor()) returning id into disabled_room;
  assert not exists(select from lawyeon_messenger.channel_members where channel_id=disabled_room and staff_id=bot);
end;
$checks$;
rollback;
