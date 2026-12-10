-- Preserve visibility of existing rooms; custom organizational channels explicitly opt in on creation.
alter table lawyeon_messenger.channels alter column nav_visible drop expression,
  alter column nav_visible set default false, alter column nav_visible set not null,
  add column nav_custom boolean not null default false;
alter table lawyeon_messenger.channels add constraint visible_navigation_rooms check (
  (not nav_visible or (nav_id is not null and kind<>'direct' and sidebar_group<>'case'))
  and (not nav_custom or (nav_visible and sidebar_group='organization')));
alter table lawyeon_messenger.channels add column nav_order_scope text generated always as (
  case when nav_visible then coalesce(nav_parent,'') end
) stored;
drop index lawyeon_messenger.navigation_sibling_order;
alter table lawyeon_messenger.channels add constraint navigation_positions unique(nav_order_scope,nav_order)
  deferrable initially deferred;
create table lawyeon_messenger.navigation_revision (
  singleton boolean primary key default true check(singleton),
  version bigint not null default 0 check(version>=0), editing_xid xid8
);
insert into lawyeon_messenger.navigation_revision default values;
-- Keep a request receipt after deletion so a delayed create retry cannot recreate the room.
create table lawyeon_messenger.navigation_creates (
  request_id uuid primary key, channel_id uuid not null unique, name text not null,
  parent_id uuid, before_id uuid
);
alter table lawyeon_messenger.navigation_revision enable row level security;
alter table lawyeon_messenger.navigation_creates enable row level security;
revoke all on lawyeon_messenger.navigation_revision,lawyeon_messenger.navigation_creates
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

create function lawyeon_messenger.navigation_admin() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from lawyeon_messenger.staff where id=lawyeon_messenger.actor()
    and enabled and can_manage_staff and lower(email)='taemin.ahn@lawyeon.com');
$$;
create function lawyeon_messenger.navigation_state() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare admin boolean:=lawyeon_messenger.navigation_admin();
begin
  if lawyeon_messenger.actor() is null then raise exception using errcode='42501',message='Approved staff required'; end if;
  return (select jsonb_build_object('version',case when admin then version end,'can_manage',admin)
    from lawyeon_messenger.navigation_revision);
end;
$$;
create function lawyeon_messenger.joined_navigation_channel(p_channel uuid) returns lawyeon_messenger.channels
language plpgsql stable security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype;
begin
  if not lawyeon_messenger.is_member(p_channel,false) then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  select * into strict room from lawyeon_messenger.channels where id=p_channel;
  if not room.nav_visible then raise exception using errcode='22023',message='Choose a visible organizational channel'; end if;
  return room;
end;
$$;

-- The edit marker belongs to this transaction and is writable only inside the private mutation
-- functions. The caller cannot enable it with a session parameter or a runtime table grant.
create or replace function lawyeon_messenger.protect_navigation() returns trigger
language plpgsql security definer set search_path='' as $$
declare permitted boolean;
begin
  if tg_op='INSERT' then
    if new.nav_id is null then return new; end if;
  elsif tg_op='DELETE' then
    if old.nav_id is null then return old; end if;
    if not old.nav_custom then raise exception using errcode='42501',message='Default navigation rooms cannot be deleted'; end if;
  else
    if (new.nav_id,new.nav_visible,new.nav_custom) is distinct from (old.nav_id,old.nav_visible,old.nav_custom)
      or (old.nav_id is not null and new.archived_at is not null and new.archived_at is distinct from old.archived_at) then
      raise exception using errcode='42501',message='Navigation identity is fixed';
    end if;
    if (new.nav_parent,new.nav_order) is not distinct from (old.nav_parent,old.nav_order) then return new; end if;
    if not old.nav_visible then raise exception using errcode='42501',message='Hidden navigation is fixed'; end if;
  end if;
  select editing_xid=pg_current_xact_id() into permitted from lawyeon_messenger.navigation_revision;
  if permitted is not true then raise exception using errcode='42501',message='Use the navigation controls'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create or replace trigger protect_navigation before insert or delete or update of nav_id,nav_visible,nav_custom,nav_parent,nav_order,archived_at
  on lawyeon_messenger.channels for each row execute function lawyeon_messenger.protect_navigation();

create function lawyeon_messenger.edit_navigation(p_create boolean,p_channel uuid,p_name text,p_parent uuid,p_before uuid,
  p_version bigint,p_request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  admin uuid:=lawyeon_messenger.actor();
  room lawyeon_messenger.channels%rowtype; parent_room lawyeon_messenger.channels%rowtype;
  marker lawyeon_messenger.channels%rowtype; receipt lawyeon_messenger.navigation_creates%rowtype;
  revision bigint; requested_name text; previous uuid[]; ordered uuid[]; siblings uuid[]; insertion integer;
  parent_depth integer; subtree_height integer:=1; cycles boolean; channel uuid; node_key text;
  spaces constant text := U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
begin
  -- Hold the administrator's approved/verified identity until this write has completed.
  perform 1 from lawyeon_messenger.staff s where s.id=admin and s.enabled and s.can_manage_staff
    and lower(s.email)='taemin.ahn@lawyeon.com' for share;
  if not found then raise exception using errcode='42501',message='Workspace administrator required'; end if;
  if p_version is null or p_version<0 then raise exception using errcode='22023',message='Navigation version required'; end if;
  select version into strict revision from lawyeon_messenger.navigation_revision for update;
  if p_create then
    requested_name:=btrim(p_name,spaces);
    if p_request is null or requested_name is null or char_length(requested_name) not between 1 and 100
      or p_name ~ U&'[\0001-\001F\007F-\009F]' then raise exception using errcode='22023',message='Invalid channel name or request'; end if;
    select * into receipt from lawyeon_messenger.navigation_creates where request_id=p_request;
    if found then
      if (receipt.name,receipt.parent_id,receipt.before_id) is distinct from (requested_name,p_parent,p_before) then
        raise exception using errcode='23505',message='Request was used for another channel';
      end if;
      room:=lawyeon_messenger.joined_navigation_channel(receipt.channel_id);
      return jsonb_build_object('id',room.id,'nav_id',room.nav_id,'version',revision,'changed',false,'conflict',false);
    end if;
    channel:=gen_random_uuid(); node_key:='custom_'||replace(channel::text,'-','');
  else
    room:=lawyeon_messenger.joined_navigation_channel(p_channel);
    channel:=room.id; node_key:=room.nav_id; requested_name:=room.name;
  end if;
  if p_parent is not null then parent_room:=lawyeon_messenger.joined_navigation_channel(p_parent); end if;
  if p_before is not null then marker:=lawyeon_messenger.joined_navigation_channel(p_before); end if;
  -- Membership revocation and archive changes cannot overtake validation of the chosen rows.
  perform 1 from lawyeon_messenger.channel_members m where m.staff_id=admin
    and m.channel_id in (p_channel,p_parent,p_before) order by m.channel_id for share;
  if (p_channel is not null and not lawyeon_messenger.is_member(p_channel,false))
    or (p_parent is not null and not lawyeon_messenger.is_member(p_parent,false))
    or (p_before is not null and not lawyeon_messenger.is_member(p_before,false)) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  if revision<>p_version then return jsonb_build_object('version',revision,'changed',false,'conflict',true); end if;
  if p_before is not null and marker.nav_parent is distinct from parent_room.nav_id then
    raise exception using errcode='22023',message='The position must be in the chosen section';
  end if;
  with recursive ancestors(id,parent,depth) as (
    select c.nav_id,c.nav_parent,1 from lawyeon_messenger.channels c where c.id=p_parent and c.nav_visible
    union all select c.nav_id,c.nav_parent,a.depth+1 from ancestors a
      join lawyeon_messenger.channels c on c.nav_id=a.parent and c.nav_visible
  ) select coalesce(max(depth),0),coalesce(bool_or(id=node_key),false) into parent_depth,cycles from ancestors;
  if not p_create then
    with recursive subtree(id,depth) as (
      select node_key,1 union all select c.nav_id,t.depth+1 from subtree t
        join lawyeon_messenger.channels c on c.nav_parent=t.id and c.nav_visible
    ) select max(depth) into subtree_height from subtree;
  end if;
  if cycles or parent_depth+subtree_height>3 then
    raise exception using errcode='22023',message='The navigation must stay within three levels and have no cycles';
  end if;
  if p_create or room.nav_parent is distinct from parent_room.nav_id then
    perform pg_advisory_xact_lock(hashtextextended(lower(requested_name),3011));
    if exists(select 1 from lawyeon_messenger.channels c where c.nav_visible and c.id<>channel
      and c.nav_parent is not distinct from parent_room.nav_id and lower(btrim(c.name,spaces))=lower(requested_name)
      and lawyeon_messenger.is_member(c.id,false)) then
      raise exception using errcode='23505',message='Another channel in this section uses that name';
    end if;
  end if;
  select coalesce(array_agg(c.id order by c.nav_order,c.id),array[]::uuid[]) into previous
    from lawyeon_messenger.channels c where c.nav_visible and c.nav_parent is not distinct from parent_room.nav_id;
  siblings:=array_remove(previous,channel);
  if p_before=channel then ordered:=previous;
  else
    insertion:=coalesce(array_position(siblings,p_before),cardinality(siblings)+1);
    ordered:=siblings[1:insertion-1] || array[channel] || siblings[insertion:cardinality(siblings)];
  end if;
  if not p_create and room.nav_parent is not distinct from parent_room.nav_id and ordered=previous then
    return jsonb_build_object('id',channel,'nav_id',node_key,'version',revision,'changed',false,'conflict',false);
  end if;
  if cardinality(ordered)>32767 then raise exception using errcode='22023',message='Too many channels in this section'; end if;
  update lawyeon_messenger.navigation_revision set editing_xid=pg_current_xact_id();
  set constraints lawyeon_messenger.navigation_positions deferred;
  if p_create then
    insert into lawyeon_messenger.channels(id,kind,name,created_by,nav_id,nav_parent,nav_order,nav_visible,nav_custom)
      values(channel,'case',requested_name,admin,node_key,parent_room.nav_id,1,true,true);
    insert into lawyeon_messenger.navigation_creates values(p_request,channel,requested_name,p_parent,p_before);
  elsif room.nav_parent is distinct from parent_room.nav_id then
    with remaining as (
      select c.id,row_number() over(order by c.nav_order,c.id) as position from lawyeon_messenger.channels c
      where c.nav_visible and c.nav_parent is not distinct from room.nav_parent and c.id<>channel
    ) update lawyeon_messenger.channels c set nav_order=r.position from remaining r
      where c.id=r.id and c.nav_order<>r.position;
  end if;
  update lawyeon_messenger.channels c set nav_parent=parent_room.nav_id,nav_order=position
    from unnest(ordered) with ordinality as layout(id,position)
    where c.id=layout.id and (c.nav_parent,c.nav_order) is distinct from (parent_room.nav_id,position);
  set constraints lawyeon_messenger.navigation_positions immediate;
  update lawyeon_messenger.navigation_revision set version=version+1,editing_xid=null returning version into revision;
  return jsonb_build_object('id',channel,'nav_id',node_key,'version',revision,'changed',true,'conflict',false);
end;
$$;
create function lawyeon_messenger.create_navigation_channel(p_name text,p_parent uuid,p_before uuid,p_expected_version bigint,p_request uuid)
returns jsonb language sql security definer set search_path='' as $$
  select lawyeon_messenger.edit_navigation(true,null,p_name,p_parent,p_before,p_expected_version,p_request);
$$;
create function lawyeon_messenger.move_navigation_channel(p_channel uuid,p_parent uuid,p_before uuid,p_expected_version bigint)
returns jsonb language sql security definer set search_path='' as $$
  select lawyeon_messenger.edit_navigation(false,p_channel,null,p_parent,p_before,p_expected_version,null);
$$;

-- Permit correction of an unused, newly created organizational leaf. Record-bearing
-- rooms retain their records. Existing client-room deletion still uses its former rules.
create or replace function lawyeon_messenger.can_delete_channel(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.can_rename_channel(p_channel) and exists(
    select 1 from lawyeon_messenger.channels c where c.id=p_channel and not c.matter_hold
      and not exists(select 1 from lawyeon_messenger.channels child where child.parent_id=c.id)
      and (c.sidebar_group='case' or (
        c.nav_custom
        and not exists(select 1 from lawyeon_messenger.channels child where child.nav_parent=c.nav_id)
        and not exists(select 1 from lawyeon_messenger.messages where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.channel_canvases where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.channel_tasks where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.work_entries where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.workflows where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.room_bookmarks where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.delivery_queue where channel_id=c.id)
        and not exists(select 1 from lawyeon_messenger.message_drafts where channel_id=c.id and body<>'')
      )));
$$;
-- Coordinate structural title checks with create/move while preserving rename's separate
-- expected-name CAS. The tree revision measures positions; a name-only edit does not advance it.
alter function lawyeon_messenger.rename_channel(uuid,text,text) rename to rename_channel_with_expected_name;
revoke all on function lawyeon_messenger.rename_channel_with_expected_name(uuid,text,text)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
create function lawyeon_messenger.rename_channel(p_channel uuid,p_name text,p_expected_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if lawyeon_messenger.navigation_admin() and lawyeon_messenger.is_member(p_channel,false)
    and exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_visible) then
    perform 1 from lawyeon_messenger.navigation_revision for update;
  end if;
  return lawyeon_messenger.rename_channel_with_expected_name(p_channel,p_name,p_expected_name);
end;
$$;
alter function lawyeon_messenger.delete_channel(uuid,text) rename to delete_channel_with_expected_name;
revoke all on function lawyeon_messenger.delete_channel_with_expected_name(uuid,text)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
create function lawyeon_messenger.delete_channel(p_channel uuid,p_expected_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; parent_key text;
begin
  if not exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_custom) then
    return lawyeon_messenger.delete_channel_with_expected_name(p_channel,p_expected_name);
  end if;
  if not lawyeon_messenger.is_member(p_channel,false) then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  if not lawyeon_messenger.navigation_admin() then raise exception using errcode='42501',message='Workspace administrator required'; end if;
  -- Take the tree lock before a room lock, as in create/move. The old RPC still checks
  -- the expected title, joins and permissions while holding the room for update.
  update lawyeon_messenger.navigation_revision set editing_xid=pg_current_xact_id();
  select nav_parent into parent_key from lawyeon_messenger.channels where id=p_channel;
  result:=lawyeon_messenger.delete_channel_with_expected_name(p_channel,p_expected_name);
  if (result->>'deleted')::boolean then
    set constraints lawyeon_messenger.navigation_positions deferred;
    with remaining as (
      select c.id,row_number() over(order by c.nav_order,c.id) as position from lawyeon_messenger.channels c
      where c.nav_visible and c.nav_parent is not distinct from parent_key
    ) update lawyeon_messenger.channels c set nav_order=r.position from remaining r where c.id=r.id and c.nav_order<>r.position;
    set constraints lawyeon_messenger.navigation_positions immediate;
    update lawyeon_messenger.navigation_revision set version=version+1;
  end if;
  update lawyeon_messenger.navigation_revision set editing_xid=null;
  return result;
end;
$$;
revoke all on function lawyeon_messenger.navigation_admin(),lawyeon_messenger.joined_navigation_channel(uuid),
  lawyeon_messenger.edit_navigation(boolean,uuid,text,uuid,uuid,bigint,uuid),lawyeon_messenger.navigation_state(),
  lawyeon_messenger.create_navigation_channel(text,uuid,uuid,bigint,uuid),lawyeon_messenger.move_navigation_channel(uuid,uuid,uuid,bigint),
  lawyeon_messenger.delete_channel(uuid,text),lawyeon_messenger.rename_channel(uuid,text,text)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.navigation_state(),lawyeon_messenger.create_navigation_channel(text,uuid,uuid,bigint,uuid),
  lawyeon_messenger.move_navigation_channel(uuid,uuid,uuid,bigint),lawyeon_messenger.delete_channel(uuid,text),
  lawyeon_messenger.rename_channel(uuid,text,text)
  to lawyeon_messenger_runtime;
