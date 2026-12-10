create table lawyeon_messenger.personal_sections (
  id uuid primary key, staff_id uuid not null default lawyeon_messenger.actor() references lawyeon_messenger.staff(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 72 and name ~ '[^[:space:]]'),
  created_at timestamptz not null default now(), unique(staff_id,id)
);
create unique index personal_section_names on lawyeon_messenger.personal_sections(staff_id,lower(name));
create table lawyeon_messenger.personal_rooms (
  staff_id uuid not null default lawyeon_messenger.actor() references lawyeon_messenger.staff(id) on delete cascade,
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  starred boolean not null default false, section_id uuid,
  primary key(staff_id,channel_id),
  foreign key(staff_id,section_id) references lawyeon_messenger.personal_sections(staff_id,id) on delete set null (section_id)
);
create table lawyeon_messenger.followed_threads (
  staff_id uuid not null default lawyeon_messenger.actor() references lawyeon_messenger.staff(id) on delete cascade,
  channel_id uuid not null, root_id uuid not null, seen_through timestamptz not null default now(),
  primary key(staff_id,root_id), foreign key(channel_id,root_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
create table lawyeon_messenger.room_bookmarks (
  id uuid primary key, channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100 and title ~ '[^[:space:]]'),
  url text not null check (char_length(url)<=2048 and url ~* '^https?://[^[:space:]]+$'),
  -- Keep the original visibility boundary if the linked room is deleted. Its removal must
  -- neither change evidence in another room nor disclose that another room links to it.
  linked_channel_id uuid,
  created_by uuid default lawyeon_messenger.actor() references lawyeon_messenger.staff(id),
  created_at timestamptz not null default now(), version integer not null default 1 check(version>0)
);
create index room_bookmarks_order on lawyeon_messenger.room_bookmarks(channel_id,created_at,id);

alter table lawyeon_messenger.personal_sections enable row level security;
alter table lawyeon_messenger.personal_rooms enable row level security;
alter table lawyeon_messenger.followed_threads enable row level security;
alter table lawyeon_messenger.room_bookmarks enable row level security;
revoke all on lawyeon_messenger.personal_sections,lawyeon_messenger.personal_rooms,
  lawyeon_messenger.followed_threads,lawyeon_messenger.room_bookmarks
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant select,insert(id,name),update(name),delete on lawyeon_messenger.personal_sections to lawyeon_messenger_runtime;
grant select,insert(channel_id,starred,section_id),update(starred,section_id) on lawyeon_messenger.personal_rooms to lawyeon_messenger_runtime;
grant select,insert(channel_id,root_id),update(seen_through),delete on lawyeon_messenger.followed_threads to lawyeon_messenger_runtime;
grant select,insert(id,channel_id,title,url,linked_channel_id),update(title,url,linked_channel_id),delete on lawyeon_messenger.room_bookmarks to lawyeon_messenger_runtime;

create policy sections_own on lawyeon_messenger.personal_sections to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor())) with check(staff_id=(select lawyeon_messenger.actor()));
create policy rooms_own on lawyeon_messenger.personal_rooms to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false))
  with check(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false));
create policy follows_own on lawyeon_messenger.followed_threads to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false))
  with check(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false)
    and exists(select 1 from lawyeon_messenger.messages m where m.id=followed_threads.root_id
      and m.channel_id=followed_threads.channel_id and m.parent_id is null));

create policy bookmarks_read on lawyeon_messenger.room_bookmarks for select to lawyeon_messenger_runtime
  using(lawyeon_messenger.is_member(channel_id,false) and (linked_channel_id is null or lawyeon_messenger.is_member(linked_channel_id,false)));
create policy bookmarks_insert on lawyeon_messenger.room_bookmarks for insert to lawyeon_messenger_runtime
  with check(created_by=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,true)
    and (linked_channel_id is null or lawyeon_messenger.is_member(linked_channel_id,false)));
create policy bookmarks_update on lawyeon_messenger.room_bookmarks for update to lawyeon_messenger_runtime
  using(lawyeon_messenger.is_member(channel_id,true) and (linked_channel_id is null or lawyeon_messenger.is_member(linked_channel_id,false)))
  with check(lawyeon_messenger.is_member(channel_id,true) and (linked_channel_id is null or lawyeon_messenger.is_member(linked_channel_id,false)));
create policy bookmarks_delete on lawyeon_messenger.room_bookmarks for delete to lawyeon_messenger_runtime
  using(lawyeon_messenger.is_member(channel_id,true) and (linked_channel_id is null or lawyeon_messenger.is_member(linked_channel_id,false)));

create function lawyeon_messenger.check_room_bookmark() returns trigger
language plpgsql set search_path='' as $$
declare
  source text;
begin
  if new.url ~* '^https?://(www\.)?lawyeon-immigration\.com(:[0-9]+)?/team([/?#]|$)' then
    if new.url<>'https://www.lawyeon-immigration.com/team/' then
      source:=substring(new.url from '^https://www\.lawyeon-immigration\.com/team/\?channel=([0-9a-f-]{36})(?:&thread=[0-9a-f-]{36})?(?:&message=[0-9a-f-]{36})?$');
      if source is null then raise exception 'Invalid messenger bookmark' using errcode='22023'; end if;
    end if;
  end if;
  if new.linked_channel_id is distinct from source::uuid then raise exception 'Mismatched bookmark destination' using errcode='22023'; end if;
  if tg_op='UPDATE' then new.version:=old.version+1; end if;
  return new;
end;
$$;
revoke all on function lawyeon_messenger.check_room_bookmark() from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
create trigger validate_room_bookmark before insert or update on lawyeon_messenger.room_bookmarks
  for each row execute function lawyeon_messenger.check_room_bookmark();
create trigger keep_held_record before update or delete on lawyeon_messenger.room_bookmarks
  for each row execute function lawyeon_messenger.keep_held_record();
create trigger block_held_truncate before truncate on lawyeon_messenger.room_bookmarks
  for each statement execute function lawyeon_messenger.block_held_truncate();

create function lawyeon_messenger.get_personal_workspace() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'sections',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',s.name) order by s.created_at,s.id)
      from lawyeon_messenger.personal_sections s),'[]'::jsonb),
    'rooms',coalesce((select jsonb_agg(jsonb_build_object('channel_id',r.channel_id,'starred',r.starred,'section_id',r.section_id))
      from lawyeon_messenger.personal_rooms r where r.starred or r.section_id is not null),'[]'::jsonb),
    'following',coalesce((select jsonb_agg(jsonb_build_object('channel_id',f.channel_id,'root_id',f.root_id))
      from lawyeon_messenger.followed_threads f),'[]'::jsonb));
$$;
revoke all on function lawyeon_messenger.get_personal_workspace() from public,anon,authenticated,service_role,lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.get_personal_workspace() to lawyeon_messenger_runtime;
