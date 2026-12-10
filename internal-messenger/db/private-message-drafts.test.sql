-- Run against the disposable integration database after schema 009. No fixture rows survive.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  setting_key constant text := 'lawyeon_messenger.google_subject';
  subject_a text := '9511'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  subject_b text := '9512'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  subject_c text := '9513'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; room uuid; other_room uuid; root uuid; reply uuid; result jsonb;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_a,subject_a||'@example.invalid','Draft QA A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_b,subject_b||'@example.invalid','Draft QA B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled)
    values(subject_c,subject_c||'@example.invalid','Draft QA C',true) returning id into c;
  perform set_config(setting_key,subject_a,true);
  room := lawyeon_messenger.open_channel('direct',null,array[b]);
  other_room := lawyeon_messenger.open_channel('direct',null,array[c]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body)
    values(room,a,'Draft test root') returning id into root;
  insert into lawyeon_messenger.messages(channel_id,actor_id,parent_id,body)
    values(room,a,root,'Draft test reply') returning id into reply;

  set local role lawyeon_messenger_runtime;
  assert not has_table_privilege(current_user,'lawyeon_messenger.message_drafts','UPDATE');
  assert not has_table_privilege(current_user,'lawyeon_messenger.message_drafts','INSERT');
  assert not has_function_privilege('anon','lawyeon_messenger.list_drafts()','EXECUTE');
  assert not has_function_privilege('authenticated','lawyeon_messenger.save_draft(uuid,uuid,text,bigint)','EXECUTE');
  result := lawyeon_messenger.get_draft(room,null);
  assert result->>'body'='' and result->>'version'='0' and result->>'updated_at' is null;
  result := lawyeon_messenger.save_draft(room,null,'  initial  ',0);
  assert result->>'body'='  initial  ' and result->>'version'='1' and result->>'updated_at' is not null;
  result := lawyeon_messenger.save_draft(room,null,'  initial  ',0);
  assert result->>'conflict'='false' and result->>'version'='1';
  result := lawyeon_messenger.save_draft(room,null,'newer',1);
  assert result->>'version'='2';
  result := lawyeon_messenger.save_draft(room,null,'stale',1);
  assert result->>'body'='newer' and result->>'conflict'='true' and result->>'version'='2';
  perform lawyeon_messenger.save_draft(room,root,'Thread text',0);
  assert (select count(*)=2 from lawyeon_messenger.list_drafts());
  begin
    perform lawyeon_messenger.save_draft(room,reply,'nested',0);
    raise exception 'A reply was accepted as a thread root';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.get_draft(other_room,root);
    raise exception 'A root from another channel was accepted';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.save_draft(room,null,repeat('x',12001),2);
    raise exception 'An oversized draft was accepted';
  exception when invalid_parameter_value then null; end;
  result := lawyeon_messenger.save_draft(room,null,'',2);
  assert result->>'version'='3' and result->>'conflict'='false';
  result := lawyeon_messenger.save_draft(room,null,'old delayed write',2);
  assert result->>'version'='3' and result->>'body'='' and result->>'conflict'='true';
  result := lawyeon_messenger.save_draft(other_room,null,'',0);
  assert result->>'version'='1';
  result := lawyeon_messenger.save_draft(other_room,null,'late first write',0);
  assert result->>'conflict'='true' and result->>'body'='';
  assert (select count(*)=1 and min(body)='Thread text' from lawyeon_messenger.list_drafts());

  perform set_config(setting_key,subject_b,true);
  assert (select count(*)=0 from lawyeon_messenger.message_drafts);
  assert (lawyeon_messenger.get_draft(room,root)->>'body')='';
  perform lawyeon_messenger.save_draft(room,root,'Second owner',0);
  assert (select count(*)=1 and min(body)='Second owner' from lawyeon_messenger.list_drafts());
  perform lawyeon_messenger.save_draft(room,null,'Before access change',0);
  perform set_config(setting_key,subject_c,true);
  begin
    perform lawyeon_messenger.get_draft(room,null);
    raise exception 'A nonmember was allowed to read the channel';
  exception when no_data_found then null; end;
  begin
    perform lawyeon_messenger.save_draft(room,null,'not a member',0);
    raise exception 'A nonmember was allowed to write to the channel';
  exception when no_data_found then null; end;

  reset role;
  update lawyeon_messenger.channel_members set can_post=false where staff_id=b and channel_id=room;
  set local role lawyeon_messenger_runtime;
  perform set_config(setting_key,subject_b,true);
  assert (lawyeon_messenger.get_draft(room,root)->>'body')='Second owner';
  begin
    perform lawyeon_messenger.save_draft(room,root,'read only',1);
    raise exception 'A read-only member was allowed to save';
  exception when no_data_found then null; end;
  result := lawyeon_messenger.save_draft(room,root,'',1);
  assert result->>'version'='2' and result->>'body'='' and result->>'conflict'='false';
  assert (select count(*)=1 and min(body)='Before access change' from lawyeon_messenger.list_drafts());

  reset role;
  delete from lawyeon_messenger.channel_members where staff_id=b and channel_id=room;
  set local role lawyeon_messenger_runtime;
  assert (select count(*)=0 from lawyeon_messenger.message_drafts);
  assert (select count(*)=0 from lawyeon_messenger.list_drafts());
end;
$checks$;
rollback;
