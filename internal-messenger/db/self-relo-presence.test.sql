begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  key constant text:='lawyeon_messenger.google_subject';
  outside_subject text:='9639'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  me uuid; outsider uuid; visible_room uuid; hidden_room uuid; root_id uuid; new_post uuid; p jsonb;
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  perform set_config(key,'30001',true);
  me:=lawyeon_messenger.actor();
  assert me is not null;
  insert into lawyeon_messenger.channels(kind,name,created_by)
    values('case','Presence visible',me) returning id into visible_room;
  insert into lawyeon_messenger.channels(kind,name,created_by)
    values('case','Presence hidden',me) returning id into hidden_room;
  set constraints lawyeon_messenger.enroll_relo_channel immediate;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id,can_post)
    values(visible_room,me,true) on conflict(channel_id,staff_id) do nothing;
  delete from lawyeon_messenger.channel_members where channel_id=hidden_room and staff_id=me;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,created_at,body)
    values(visible_room,bot,'relo',now()-interval '8 minutes','Earlier bot activity') returning id into root_id;
  -- A delegate speaking as Relo and a private post must not renew Relo's visible status.
  perform lawyeon_messenger.post_delegated_relo_reply(
    visible_room,root_id,'Delegated reply',gen_random_uuid(),false,array[]::text[],array[]::bytea[]);
  perform lawyeon_messenger.post_relo(hidden_room,'Private bot post',null,gen_random_uuid());
  set local role lawyeon_messenger_runtime;
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=bot::text;
  assert p->>'service'='true' and p->>'presence'='inactive' and p->>'last_active_minutes'='8';
  assert not (p ?| array['last_active_at','active_until','revision','away','time_zone']);
  perform lawyeon_messenger.team_presence_heartbeat(null);
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=me::text;
  assert p->>'self'='true' and p->>'presence'='active' and not (p ? 'last_active_minutes');
  reset role;
  update lawyeon_messenger.team_availability set
    last_active_at=now()-interval '8 minutes',active_until=now()-interval '8 minutes'+interval '95 seconds' where staff_id=me;
  new_post:=lawyeon_messenger.post_relo(visible_room,'Visible bot post',null,gen_random_uuid());
  set local role lawyeon_messenger_runtime;
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=me::text;
  assert p->>'self'='true' and p->>'presence'='inactive' and p->>'last_active_minutes'='8';
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=bot::text;
  assert p->>'presence'='active' and not (p ? 'last_active_minutes');
  reset role;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(outside_subject,outside_subject||'@example.invalid','Private viewer',true) returning id into outsider;
  delete from lawyeon_messenger.channel_members where channel_id in (visible_room,hidden_room) and staff_id=outsider;
  perform set_config(key,outside_subject,true);
  set local role lawyeon_messenger_runtime;
  perform lawyeon_messenger.team_presence_heartbeat('UTC');
  p:=lawyeon_messenger.team_directory_profiles();
  assert jsonb_array_length(p)=2;
  assert p @> jsonb_build_array(jsonb_build_object('id',outsider,'self',true,'presence','active'),
    jsonb_build_object('id',bot,'service',true,'presence','inactive'));
  assert not exists(select from jsonb_array_elements(p) e where
    e ?| array['title','status','time_zone','local_time','revision','last_active_at','last_active_minutes']);
  begin
    perform lawyeon_messenger.team_profile_save(me,'test','','',0,false,0);
    raise exception 'Viewer outside the directory edited a staff profile';
  exception when insufficient_privilege then null; end;
  reset role;
  assert not exists(select from lawyeon_messenger.team_profiles where staff_id=outsider);
  update lawyeon_messenger.team_availability set
    last_active_at=now()-interval '8 minutes',active_until=now()-interval '8 minutes'+interval '95 seconds' where staff_id=outsider;
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=outsider::text;
  assert p->>'presence'='inactive' and p->>'last_active_minutes'='8';
  update lawyeon_messenger.staff set enabled=false where id=outsider;
  set local role lawyeon_messenger_runtime;
  begin
    perform lawyeon_messenger.team_directory_profiles(); raise exception 'Disabled staff read presence';
  exception when insufficient_privilege then null; end;
  perform set_config(key,'',true);
  begin
    perform lawyeon_messenger.team_presence_heartbeat(null); raise exception 'Missing account wrote a heartbeat';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config(key,'30001',true);
  -- A removed post and deleted root cease to influence even the rounded activity time.
  update lawyeon_messenger.messages set deleted_at=now(),revision=revision+1 where id in (root_id,new_post);
  set local role lawyeon_messenger_runtime;
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=bot::text;
  assert p->>'presence'='inactive' and not (p ? 'last_active_minutes');
  reset role;
  update lawyeon_messenger.staff set enabled=false where id=bot;
  assert not exists(select from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=bot::text);
end;
$checks$;
rollback;
