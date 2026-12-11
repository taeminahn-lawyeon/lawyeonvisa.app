-- Synthetic identities, isolated PostgreSQL integration database only.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  k constant text:='lawyeon_messenger.google_subject';
  viewer text:='9637'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  subject_id uuid; p jsonb; elapsed integer;
begin
  if current_database()<>'messenger_ci' then raise exception 'Disposable messenger database required'; end if;
  select id into strict subject_id from lawyeon_messenger.staff where google_subject='30001';
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    select viewer,'schkim@lawyeon.com','Directory viewer',true
    where not exists(select 1 from lawyeon_messenger.staff where lower(email)='schkim@lawyeon.com');
  update lawyeon_messenger.staff set google_subject=coalesce(google_subject,viewer)
    where lower(email)='schkim@lawyeon.com' returning google_subject into viewer;
  perform set_config(k,viewer,true);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.team_availability','SELECT');
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=subject_id::text;
  assert p->>'presence'='inactive' and not (p ?| array['last_active_at','last_active_minutes','last_active_days']);
  perform set_config(k,'30001',true);
  perform lawyeon_messenger.team_presence_heartbeat('Asia/Seoul');
  perform set_config(k,viewer,true);
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=subject_id::text;
  assert p->>'presence'='active' and not (p ?| array['last_active_at','last_active_minutes','last_active_days']);
  foreach elapsed in array array[8,125,4320] loop
    reset role;
    update lawyeon_messenger.team_availability
      set last_active_at=now()-make_interval(mins=>elapsed),active_until=now()-make_interval(mins=>elapsed)+interval '95 seconds'
      where staff_id=subject_id;
    set local role lawyeon_messenger_runtime;
    perform lawyeon_messenger.team_presence_heartbeat(null);
    select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=subject_id::text;
    assert p->>'presence'='inactive' and not (p ?| array['last_active_at','active_until','revision','time_zone']);
    assert (p->>'last_active_days')::integer=(now() at time zone 'Asia/Seoul')::date -
      ((now()-make_interval(mins=>elapsed)) at time zone 'Asia/Seoul')::date;
    if elapsed=8 then assert p->>'last_active_minutes'='8';
    elsif elapsed=125 and p->>'last_active_days'='0' then assert p->>'last_active_minutes'='120';
    else assert p->>'last_active_minutes' is null; end if;
  end loop;
  perform set_config(k,'30001',true);
  perform lawyeon_messenger.team_presence_heartbeat(null);
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=subject_id::text;
  assert p->>'presence'='active';
  perform lawyeon_messenger.team_profile_save(subject_id,'','','',0,true,(p->>'revision')::integer);
  perform lawyeon_messenger.team_presence_heartbeat(null);
  perform set_config(k,viewer,true);
  select e into strict p from jsonb_array_elements(lawyeon_messenger.team_directory_profiles()) e where e->>'id'=subject_id::text;
  assert p->>'presence'='away' and not (p ?| array['last_active_at','last_active_minutes','last_active_days']);
  reset role;
  assert not exists(select from lawyeon_messenger.team_availability where staff_id=subject_id);
end;
$checks$;
rollback;
