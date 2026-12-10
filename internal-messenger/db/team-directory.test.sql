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
  result:=lawyeon_messenger.team_profile_save('담당','☕','검토 중',30,false,rev);
  perform lawyeon_messenger.team_presence_heartbeat('Asia/Seoul');
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert own->>'name'=name_before and own->>'title'='담당' and own->>'status'='검토 중' and own->>'emoji'='☕';
  assert own->>'presence'='active' and own->>'local_time'~'^[0-9]{2}:[0-9]{2}$' and (own->>'status_until')::timestamptz > now();
  begin
    perform lawyeon_messenger.team_profile_save('stale','','',0,true,rev);
    raise exception 'Stale profile revision accepted';
  exception when unique_violation then null; end;
  perform set_config(k,sb,true);
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert other->>'status'='검토 중' and not (other ?| array['revision','away','status_until','time_zone','heartbeat','last_seen','email']);
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=b::text;
  perform lawyeon_messenger.team_profile_save('B','','',0,true,(own->>'revision')::int);
  perform lawyeon_messenger.team_presence_heartbeat('UTC');
  select el into own from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=b::text;
  assert own->>'presence'='away';
  assert not exists(select 1 from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=x::text);
  select el into other from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) el where el->>'id'=a::text;
  assert other->>'title'='담당';
  perform set_config(k,sx,true);
  begin
    perform lawyeon_messenger.team_directory_profiles(); raise exception 'Outside identity read staff directory';
  exception when insufficient_privilege then null; end;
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
