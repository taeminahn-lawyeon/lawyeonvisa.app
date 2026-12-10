-- Run only against the disposable integration PostgreSQL database.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  key constant text := 'lawyeon_messenger.google_subject';
  sa text := '131'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text := '132'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text := '133'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sd text := '134'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid; b uuid; c uuid; d uuid; pair uuid; grp uuid; msg uuid; forwarded uuid;
  token uuid := gen_random_uuid(); preview_data jsonb;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sa,sa||'@example.invalid','Sharing A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sb,sb||'@example.invalid','Sharing B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sc,sc||'@example.invalid','Sharing C',true) returning id into c;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sd,sd||'@example.invalid','Sharing D',true) returning id into d;
  perform set_config(key,sa,true);
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege('anon','lawyeon_messenger.forward_message(uuid,uuid,uuid,text,uuid)','EXECUTE');
  assert not has_table_privilege(current_user,'lawyeon_messenger.message_forwards','SELECT');
  pair := lawyeon_messenger.open_direct_conversation(array[b]);
  assert pair=lawyeon_messenger.open_channel('direct',null,array[b]);
  grp := lawyeon_messenger.open_direct_conversation(array[b,c]);
  assert grp<>pair and (select is_group_dm from lawyeon_messenger.channels where id=grp);
  assert not (select is_group_dm from lawyeon_messenger.channels where id=pair);
  assert grp=lawyeon_messenger.open_direct_conversation(array[c,b]);
  perform set_config(key,sc,true);
  assert grp=lawyeon_messenger.open_direct_conversation(array[a,b]);
  assert not exists(select 1 from lawyeon_messenger.channels where id=pair);
  perform set_config(key,sa,true);
  begin
    perform lawyeon_messenger.open_direct_conversation(array[b,b]);
    raise exception 'duplicate participants accepted';
  exception when sqlstate '22023' then null; end;
  begin
    perform lawyeon_messenger.open_direct_conversation(array[b,'626f7400-0000-4000-8000-000000000001'::uuid]);
    raise exception 'cloud identity added to private conversation';
  exception when sqlstate '22023' then null; end;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body)
    values(pair,a,'staff','Private original') returning id into msg;
  insert into lawyeon_messenger.message_files(channel_id,message_id,position,name,bytes)
    values(pair,msg,0,'private-letter.pdf',decode('4142','hex'));
  forwarded := lawyeon_messenger.forward_message(pair,msg,grp,'A note for the group',token);
  assert lawyeon_messenger.forward_message(pair,msg,grp,'A note for the group',token)=forwarded;
  begin
    perform lawyeon_messenger.forward_message(pair,msg,grp,'Different request',token);
    raise exception 'changed retry accepted';
  exception when unique_violation then null; end;
  perform set_config(key,sb,true);
  select preview into preview_data from lawyeon_messenger.forward_previews(array[forwarded]);
  assert preview_data->>'available'='true' and preview_data->>'body'='Private original';
  assert preview_data->'files'->>0='private-letter.pdf' and preview_data->>'channel_id'=pair::text;
  perform set_config(key,sc,true);
  select preview into preview_data from lawyeon_messenger.forward_previews(array[forwarded]);
  assert preview_data='{"available":false}'::jsonb;
  assert (select body='A note for the group' from lawyeon_messenger.messages where id=forwarded);
  assert not exists(select 1 from lawyeon_messenger.message_files where message_id=msg or message_id=forwarded);
  begin
    perform lawyeon_messenger.forward_message(pair,msg,grp,'attempt',gen_random_uuid());
    raise exception 'unauthorized source forwarded';
  exception when sqlstate 'P0002' then null; end;
  perform set_config(key,sd,true);
  assert not exists(select 1 from lawyeon_messenger.forward_previews(array[forwarded]));
  assert not exists(select 1 from lawyeon_messenger.channels where id in (grp,pair));
  perform set_config(key,sa,true);
  perform lawyeon_messenger.change_message(pair,msg,'edit','Edited original',0,null);
  assert (select preview->>'body'='Edited original' from lawyeon_messenger.forward_previews(array[forwarded]));
  perform lawyeon_messenger.change_message(pair,msg,'delete',null,1,null);
  assert (select preview='{"available":false}'::jsonb from lawyeon_messenger.forward_previews(array[forwarded]));
  begin
    perform lawyeon_messenger.forward_message(pair,msg,grp,'gone',gen_random_uuid());
    raise exception 'deleted source forwarded';
  exception when sqlstate 'P0002' then null; end;
  reset role;
  delete from lawyeon_messenger.messages where id=msg;
  if to_regprocedure('lawyeon_messenger.matter_governance(uuid)') is null then
    assert exists(select 1 from lawyeon_messenger.message_forwards where message_id=forwarded and source_id is null);
  else
    assert exists(select 1 from lawyeon_messenger.message_forwards where message_id=forwarded and source_id=msg);
  end if;
  set local role lawyeon_messenger_runtime;
  assert (select preview='{"available":false}'::jsonb from lawyeon_messenger.forward_previews(array[forwarded]));
end;
$test$;
rollback;
