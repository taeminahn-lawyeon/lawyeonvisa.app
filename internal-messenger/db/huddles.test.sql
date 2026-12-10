-- This integration fixture runs in a disposable cluster or under rollback; it leaves no accounts or calls.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  k constant text := 'lawyeon_messenger.google_subject';
  sa text := '9711'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text := '9712'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sx text := '9713'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; x uuid; room uuid; other_room uuid;
  pa uuid := gen_random_uuid(); pb uuid := gen_random_uuid(); px uuid := gen_random_uuid();
  sig uuid := gen_random_uuid(); payload jsonb := '{"type":"offer","sdp":"v=0 example"}'; res jsonb;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sa,sa||'@example.invalid','Huddle A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sb,sb||'@example.invalid','Huddle B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(sx,sx||'@example.invalid','Huddle X',true) returning id into x;
  perform set_config(k,sa,true);
  room := lawyeon_messenger.open_channel('direct',null,array[b]);
  other_room := lawyeon_messenger.open_channel('direct',null,array[x]);
  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.huddle_signals','SELECT');
  assert not has_function_privilege('anon','lawyeon_messenger.huddle_exchange(uuid,text,uuid,uuid,uuid,jsonb,uuid[],boolean,boolean,boolean)','EXECUTE');
  res:=lawyeon_messenger.huddle_exchange(room,'join',pa,null,null,null,null,true,false,false);
  assert jsonb_array_length(res->'participants')=1 and res->'participants'->0->>'name'='Huddle A';
  begin
    perform lawyeon_messenger.huddle_exchange(other_room,'join',px,null,null,null,null,false,false,false);
    raise exception 'Joined two devices without leaving';
  exception when unique_violation then null; end;
  perform set_config(k,sb,true);
  res:=lawyeon_messenger.huddle_exchange(room,'join',pb,null,null,null,null,true,false,false);
  assert jsonb_array_length(res->'participants')=2;
  begin
    perform lawyeon_messenger.huddle_exchange(room,'poll',pa,null,null,null,null,false,false,false);
    raise exception 'Opened another member session';
  exception when no_data_found then null; end;
  perform set_config(k,sa,true);
  perform lawyeon_messenger.huddle_exchange(room,'signal',pa,pb,sig,payload,null,null,null,null);
  perform lawyeon_messenger.huddle_exchange(room,'signal',pa,pb,sig,payload,null,null,null,null);
  res:=lawyeon_messenger.huddle_exchange(room,'poll',pa,null,null,null,null,false,false,false);
  assert jsonb_array_length(res->'signals')=0;
  perform set_config(k,sb,true);
  res:=lawyeon_messenger.huddle_exchange(room,'poll',pb,null,null,null,null,true,true,false);
  assert jsonb_array_length(res->'signals')=1 and res->'signals'->0->>'from'=pa::text;
  res:=lawyeon_messenger.huddle_exchange(room,'poll',pb,null,null,null,array[sig],true,true,false);
  assert jsonb_array_length(res->'signals')=0;
  perform set_config(k,sx,true);
  begin
    perform lawyeon_messenger.huddle_exchange(room,'status',null,null,null,null,null,null,null,null);
    raise exception 'Nonmember read huddle presence';
  exception when no_data_found then null; end;
  perform lawyeon_messenger.huddle_exchange(other_room,'join',px,null,null,null,null,true,false,false);
  begin
    perform lawyeon_messenger.huddle_exchange(other_room,'signal',px,pb,gen_random_uuid(),payload,null,null,null,null);
    raise exception 'Delivered signal to different room';
  exception when no_data_found then null; end;
  perform set_config(k,sa,true);
  perform lawyeon_messenger.huddle_exchange(room,'leave',pa,null,null,null,null,null,null,null);
  res:=lawyeon_messenger.huddle_exchange(room,'status',null,null,null,null,null,null,null,null);
  assert res->>'count'='1';
  reset role;
  delete from lawyeon_messenger.channel_members where channel_id=room and staff_id=b;
  assert not exists (select 1 from lawyeon_messenger.huddle_peers where id=pb);
  update lawyeon_messenger.huddle_peers set seen_at=now()-interval '5 minutes' where id=px;
  perform set_config(k,sx,true);
  set local role lawyeon_messenger_runtime;
  res:=lawyeon_messenger.huddle_exchange(other_room,'status',null,null,null,null,null,null,null,null);
  assert res->>'count'='0';
end;
$checks$;
rollback;
