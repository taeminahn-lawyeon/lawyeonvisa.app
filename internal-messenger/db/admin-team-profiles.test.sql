-- Disposable integration database fixture. The transaction rolls back every profile, heartbeat and test identity.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  k constant text:='lawyeon_messenger.google_subject';
  sa text:='9623'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text:='9624'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sx text:='9625'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; x uuid; result jsonb; own jsonb; other jsonb; rev integer; name_before text;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    select sa,'taemin.ahn@lawyeon.com','Directory fixture A',true
    where not exists(select 1 from lawyeon_messenger.staff where lower(email)='taemin.ahn@lawyeon.com');
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    select sb,'schkim@lawyeon.com','Directory fixture B',true
    where not exists(select 1 from lawyeon_messenger.staff where lower(email)='schkim@lawyeon.com');
  update lawyeon_messenger.staff set google_subject=coalesce(google_subject,sa)
    where lower(email)='taemin.ahn@lawyeon.com' returning id,google_subject,display_name into a,sa,name_before;
  update lawyeon_messenger.staff set google_subject=coalesce(google_subject,sb)
    where lower(email)='schkim@lawyeon.com' returning id,google_subject into b,sb;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sx,sx||'@example.invalid','Outside directory',true) returning id into x;
  perform set_config(k,sa,true);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.team_profiles','UPDATE');
  assert not has_table_privilege(current_user,'lawyeon_messenger.team_availability','SELECT');
  assert not has_function_privilege('anon','lawyeon_messenger.team_directory_profiles()','EXECUTE');
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  rev:=(own->>'revision')::int;
  result:=lawyeon_messenger.team_profile_save(a,'담당','☕','검토 중',30,false,rev);
  perform lawyeon_messenger.team_presence_heartbeat('Asia/Seoul');
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert own->>'name'=name_before and own->>'title'='담당' and own->>'status'='검토 중' and own->>'emoji'='☕';
  assert own->>'presence'='active' and own->>'local_time'~'^[0-9]{2}:[0-9]{2}$' and (own->>'status_until')::timestamptz > now();
  begin
    perform lawyeon_messenger.team_profile_save(a,'stale','','',0,true,rev);
    raise exception 'Stale profile revision accepted';
  exception when unique_violation then null; end;
  assert not has_function_privilege(current_user,'lawyeon_messenger.team_profile_save(text,text,text,integer,boolean,integer)','EXECUTE');
  assert not has_function_privilege('anon','lawyeon_messenger.team_profile_save(uuid,text,text,text,integer,boolean,integer)','EXECUTE');
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=b::text;
  assert other ? 'revision' and not (other ? 'self');
  perform lawyeon_messenger.team_profile_save(b,'B','','',0,true,(other->>'revision')::int);
  begin
    perform lawyeon_messenger.team_profile_save(x,'outsider','','',0,false,0);
    raise exception 'Outside account was editable';
  exception when no_data_found then null; end;
  perform set_config(k,sb,true);
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert other->>'status'='검토 중' and not (other ?| array['revision','away','status_until','time_zone','heartbeat','last_seen','email']);
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=b::text;
  assert own->>'title'='B' and not (own ? 'revision');
  begin
    perform lawyeon_messenger.team_profile_save(b,'self','','',0,false,1);
    raise exception 'Non-admin changed own profile';
  exception when insufficient_privilege then null; end;
  begin
    perform lawyeon_messenger.team_profile_save(a,'other','','',0,false,1);
    raise exception 'Non-admin changed another profile';
  exception when insufficient_privilege then null; end;
  perform lawyeon_messenger.team_presence_heartbeat('UTC');
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=b::text;
  assert own->>'presence'='away';
  assert not exists(select 1 from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=x::text);
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert other->>'title'='담당';
  perform set_config(k,sx,true);
  if to_regprocedure('lawyeon_messenger.presence_actor()') is null then
    begin
      perform lawyeon_messenger.team_directory_profiles(); raise exception 'Outside identity read staff directory';
    exception when insufficient_privilege then null; end;
  else
    result:=lawyeon_messenger.team_directory_profiles();
    -- Only schema 039 projected service activity alongside an outside viewer.
    assert jsonb_array_length(result)=case
      when to_regclass('lawyeon_messenger.messages_relo_activity') is null then 1 else 2 end;
    assert result @> jsonb_build_array(jsonb_build_object('id',x,'self',true));
    assert not exists(select from jsonb_array_elements(result) e
      where e->>'id' not in (x::text,'626f7400-0000-4000-8000-000000000001') or e ? 'title' or e ? 'revision');
  end if;
  begin
    perform lawyeon_messenger.team_profile_save('fake','','',0,false,0); raise exception 'Outside identity wrote a profile';
  exception when insufficient_privilege then null; end;
  reset role;
  update lawyeon_messenger.team_profiles set status_until=now()-interval '1 minute' where staff_id=a;
  update lawyeon_messenger.team_availability set active_until=now()-interval '1 second' where staff_id=a;
  perform set_config(k,sb,true);
  set local role lawyeon_messenger_runtime;
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert other->>'emoji'='' and other->>'status'='' and other->>'presence'='inactive';
end;
$checks$;
rollback;
