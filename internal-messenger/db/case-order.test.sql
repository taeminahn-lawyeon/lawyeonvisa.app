-- Synthetic case channels only. No changes survive the fixture transaction.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  subject_key constant text:='lawyeon_messenger.google_subject';
  signature constant text:='lawyeon_messenger.move_case_channel(uuid,text,text,uuid,bigint)';
  other_subject text:='351'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  manager_id uuid; colleague uuid; a uuid; b uuid; d uuid; dest uuid; invisible uuid; dm uuid;
  result jsonb; version_no bigint; parent uuid; people uuid[];
begin
  if current_database()<>'messenger_ci' then raise exception 'Use the disposable integration database'; end if;
  assert not has_function_privilege('anon',signature,'EXECUTE');
  assert not has_function_privilege('authenticated',signature,'EXECUTE');
  assert not has_function_privilege('lawyeon_messenger_runtime','lawyeon_messenger.protect_case_order()','EXECUTE');
  perform set_config(subject_key,'30001',true);
  manager_id:=lawyeon_messenger.actor();
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(other_subject,other_subject||'@example.invalid','Order fixture member',true) returning id into colleague;
  a:=lawyeon_messenger.open_case_channel('Matter A',array[colleague],'inquiry');
  b:=lawyeon_messenger.open_case_channel('Matter B',array[colleague],'inquiry');
  d:=lawyeon_messenger.open_case_channel('Matter D',array[colleague],'inquiry');
  dest:=lawyeon_messenger.open_case_channel('Closed matter',array[colleague],'closed');
  invisible:=lawyeon_messenger.open_case_channel('Hidden matter',array[colleague],'inquiry');
  delete from lawyeon_messenger.channel_members where channel_id=invisible and staff_id=manager_id;
  dm:=lawyeon_messenger.open_direct_conversation(array[colleague]);
  select parent_id into parent from lawyeon_messenger.channels where id=d;
  select array_agg(staff_id order by staff_id) into people from lawyeon_messenger.channel_members where channel_id=d;
  perform lawyeon_messenger.set_matter_hold(a,true,0,'Matter A');
  begin
    update lawyeon_messenger.channels set case_order=1 where id=b;
    raise exception 'Bypassed the drag controls';
  exception when insufficient_privilege then null; end;
  set local role lawyeon_messenger_runtime;
  version_no:=(lawyeon_messenger.navigation_state()->>'version')::bigint;
  perform set_config(subject_key,other_subject,true);
  begin perform lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',a,version_no); raise exception 'Regular user changed positions';
  exception when insufficient_privilege then null; end;
  perform set_config(subject_key,'30001',true);
  begin perform lawyeon_messenger.move_case_channel(dm,'inquiry','inquiry',a,version_no); raise exception 'DM accepted';
  exception when invalid_parameter_value then null; end;
  begin perform lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',invisible,version_no); raise exception 'Private anchor accepted';
  exception when no_data_found then null; end;
  begin perform lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',dest,version_no); raise exception 'Wrong phase accepted';
  exception when invalid_parameter_value then null; end;
  result:=lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',a,version_no);
  assert result->>'id'=d::text and (result->>'version')::bigint=version_no+1 and result->>'changed'='true';
  assert (select array_agg(id order by case_order)=array[d,a,b] from lawyeon_messenger.channels where id in (a,b,d));
  assert (lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',null,version_no)->>'conflict')='true';
  version_no:=version_no+1;
  assert (lawyeon_messenger.move_case_channel(d,'inquiry','inquiry',a,version_no)->>'changed')='false';
  assert (lawyeon_messenger.move_case_channel(d,'closed','active',dest,version_no)->>'conflict')='true';
  result:=lawyeon_messenger.move_case_channel(d,'closed','inquiry',dest,version_no);
  assert result->>'changed'='true' and (result->>'version')::bigint=version_no+1;
  assert (select array_agg(id order by case_order)=array[d,dest] from lawyeon_messenger.channels where id in (dest,d));
  assert exists(select from lawyeon_messenger.channels where id=d and case_phase='closed' and case_status='종결'
    and parent_id=parent and nav_order is null and nav_id is null);
  version_no:=version_no+1;
  result:=lawyeon_messenger.move_case_channel(d,'inquiry','closed',null,version_no);
  assert result->>'changed'='true' and (result->>'version')::bigint=version_no+1;
  assert (select array_agg(id order by case_order)=array[a,b,d] from lawyeon_messenger.channels where id in (a,b,d));
  perform lawyeon_messenger.set_case_info(d,'종결','');
  assert exists(select from lawyeon_messenger.channels where id=d and case_phase='closed' and case_order is null);
  reset role;
  assert exists(select from lawyeon_messenger.channels where id=a and matter_hold);
  assert exists(select from lawyeon_messenger.channels where id=invisible and case_order is null);
  assert (select array_agg(staff_id order by staff_id)=people from lawyeon_messenger.channel_members where channel_id=d);
  update lawyeon_messenger.channel_members set can_post=false where channel_id=b and staff_id=manager_id;
  begin perform lawyeon_messenger.move_case_channel(b,'active','inquiry',null,version_no+1); raise exception 'Read-only channel moved';
  exception when insufficient_privilege then null; end;
end;
$checks$;
rollback;
