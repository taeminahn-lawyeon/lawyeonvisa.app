-- Disposable schema 020 DB, rollback-only. The runtime role exercises all row policies.
begin;
set local plpgsql.check_asserts=on;
do $checks$
declare
  key constant text:='lawyeon_messenger.google_subject';
  sa text:='201'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sb text:='202'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  sc text:='203'||regexp_replace(gen_random_uuid()::text,'[^0-9]','','g');
  a uuid;b uuid;c uuid;ab uuid;ac uuid;root uuid;reply_id uuid;section uuid:=gen_random_uuid();
  shared_link uuid:=gen_random_uuid();private_link uuid:=gen_random_uuid();data jsonb; touched integer;
  held_case uuid; linked_case uuid; evidence_id uuid:=gen_random_uuid(); evidence_url text;
begin
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sa,sa||'@example.invalid','Personal A',true) returning id into a;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sb,sb||'@example.invalid','Personal B',true) returning id into b;
  insert into lawyeon_messenger.staff(google_subject,email,display_name,enabled) values(sc,sc||'@example.invalid','Personal C',true) returning id into c;
  perform set_config(key,sa,true);
  ab:=lawyeon_messenger.open_channel('direct',null,array[b]);ac:=lawyeon_messenger.open_channel('direct',null,array[c]);
  insert into lawyeon_messenger.messages(channel_id,actor_id,body) values(ab,a,'Root') returning id into root;
  insert into lawyeon_messenger.messages(channel_id,actor_id,body,parent_id) values(ab,b,'Reply',root) returning id into reply_id;
  set local role lawyeon_messenger_runtime;
  assert not has_function_privilege('anon','lawyeon_messenger.get_personal_workspace()','EXECUTE');
  insert into lawyeon_messenger.personal_sections(id,name) values(section,'My cases');
  insert into lawyeon_messenger.personal_rooms(channel_id,starred,section_id) values(ab,true,section);
  insert into lawyeon_messenger.followed_threads(channel_id,root_id) values(ab,root);
  data:=lawyeon_messenger.get_personal_workspace();
  assert data->'rooms'->0->>'channel_id'=ab::text and data->'rooms'->0->>'starred'='true';
  assert data->'sections'->0->>'id'=section::text and data->'following'->0->>'root_id'=root::text;
  begin
    insert into lawyeon_messenger.followed_threads(channel_id,root_id) values(ab,reply_id);
    raise exception 'followed a reply as a thread root';
  exception when insufficient_privilege then null; end;
  insert into lawyeon_messenger.room_bookmarks(id,channel_id,title,url)
    values(shared_link,ab,'Public reference','https://example.invalid/reference');
  insert into lawyeon_messenger.room_bookmarks(id,channel_id,title,url,linked_channel_id)
    values(private_link,ab,'Members-only reference','https://www.lawyeon-immigration.com/team/?channel='||ac::text,ac);
  begin
    insert into lawyeon_messenger.room_bookmarks(id,channel_id,title,url)
      values(gen_random_uuid(),ab,'Workspace link missing source guard','https://www.lawyeon-immigration.com/team/?channel='||ac::text);
    raise exception 'missing source guard accepted';
  exception when sqlstate '22023' then null; end;
  perform set_config(key,sb,true);
  assert lawyeon_messenger.get_personal_workspace()='{"sections":[],"rooms":[],"following":[]}'::jsonb;
  insert into lawyeon_messenger.personal_sections(id,name) values(gen_random_uuid(),'My cases');
  assert not exists(select 1 from lawyeon_messenger.personal_sections where id=section);
  update lawyeon_messenger.followed_threads set seen_through=now() where root_id=root;
  get diagnostics touched=row_count;assert touched=0;
  assert (select count(*)=1 from lawyeon_messenger.room_bookmarks where channel_id=ab);
  assert not exists(select 1 from lawyeon_messenger.room_bookmarks where id=private_link);
  update lawyeon_messenger.room_bookmarks set title='Team update' where id=shared_link and version=1;
  assert (select version=2 from lawyeon_messenger.room_bookmarks where id=shared_link);
  begin
    insert into lawyeon_messenger.room_bookmarks(id,channel_id,title,url,linked_channel_id)
      values(gen_random_uuid(),ab,'Unauthorized','https://www.lawyeon-immigration.com/team/?channel='||ac::text,ac);
    raise exception 'linked a private unjoined case';
  exception when insufficient_privilege then null; end;
  perform set_config(key,sc,true);
  assert not exists(select 1 from lawyeon_messenger.room_bookmarks where channel_id=ab);
  begin
    insert into lawyeon_messenger.personal_rooms(channel_id,starred) values(ab,true);
    raise exception 'starred an inaccessible DM';
  exception when insufficient_privilege then null; end;
  perform set_config(key,sa,true);
  delete from lawyeon_messenger.personal_sections where id=section;
  assert (select starred and section_id is null from lawyeon_messenger.personal_rooms where channel_id=ab);
  delete from lawyeon_messenger.followed_threads where root_id=root;
  assert jsonb_array_length(lawyeon_messenger.get_personal_workspace()->'following')=0;

  -- Only the admin belongs to both cases. Neither single-room member may discover
  -- the other room or encounter a hold error when addressing the invisible bookmark.
  perform set_config(key,'30001',true);
  held_case:=lawyeon_messenger.open_channel('case','Held bookmark fixture',array[a]);
  linked_case:=lawyeon_messenger.open_channel('case','Linked case fixture',array[b]);
  evidence_url:='https://www.lawyeon-immigration.com/team/?channel='||linked_case::text;
  insert into lawyeon_messenger.room_bookmarks(id,channel_id,title,url,linked_channel_id)
    values(evidence_id,held_case,'Private source',evidence_url,linked_case);
  data:=lawyeon_messenger.set_matter_hold(held_case,true,0,'Held bookmark fixture');
  assert data->>'held'='true';
  begin
    update lawyeon_messenger.room_bookmarks set title='Overwrite' where id=evidence_id;
    raise exception 'Updated a held bookmark';
  exception when insufficient_privilege then null; end;
  begin
    delete from lawyeon_messenger.room_bookmarks where id=evidence_id;
    raise exception 'Deleted a held bookmark';
  exception when insufficient_privilege then null; end;
  perform set_config(key,sa,true);
  assert not exists(select 1 from lawyeon_messenger.room_bookmarks where id=evidence_id);
  delete from lawyeon_messenger.room_bookmarks where id=evidence_id;
  get diagnostics touched=row_count;assert touched=0;
  perform set_config(key,sb,true);
  assert not exists(select 1 from lawyeon_messenger.room_bookmarks where id=evidence_id);
  update lawyeon_messenger.room_bookmarks set title='Probe held case' where id=evidence_id;
  get diagnostics touched=row_count;assert touched=0;

  -- The unrelated linked case can disappear normally; its deletion cannot disclose
  -- or remove a bookmark held as evidence elsewhere.
  perform set_config(key,'30001',true);
  assert exists(select 1 from lawyeon_messenger.room_bookmarks where id=evidence_id);
  data:=lawyeon_messenger.delete_channel(linked_case,'Linked case fixture');
  assert data=jsonb_build_object('id',linked_case,'name','Linked case fixture','deleted',true,'conflict',false);
  assert not exists(select 1 from lawyeon_messenger.room_bookmarks where id=evidence_id);
  reset role;
  begin
    truncate lawyeon_messenger.room_bookmarks;
    raise exception 'Truncated held bookmark evidence';
  exception when insufficient_privilege then null; end;
  assert exists(select 1 from lawyeon_messenger.room_bookmarks where id=evidence_id
    and channel_id=held_case and linked_channel_id=linked_case and title='Private source'
    and url=evidence_url and version=1);
end;
$checks$;
rollback;
