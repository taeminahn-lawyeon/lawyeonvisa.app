-- Keep the channel ID, members and position for restoration. The visible tree filters
-- archived_at separately. Phase headings still own their case lists even when empty.
create function lawyeon_messenger.archivable_navigation_leaf(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from lawyeon_messenger.channels c
    where c.id=p_channel and c.nav_visible and c.kind='case' and not c.is_case_root
      and c.nav_id not in ('inquiries','active_cases','closed_cases')
      -- Include archived children so restoring a child never leaves it without a parent.
      and not exists(select 1 from lawyeon_messenger.channels child
        where child.nav_visible and child.nav_parent=c.nav_id)
  );
$$;
revoke all on function lawyeon_messenger.archivable_navigation_leaf(uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

-- Create and move share this check for the target, parent and insertion point.
create or replace function lawyeon_messenger.joined_navigation_channel(p_channel uuid) returns lawyeon_messenger.channels
language plpgsql stable security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype;
begin
  if not lawyeon_messenger.is_member(p_channel,false) then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  select * into strict room from lawyeon_messenger.channels where id=p_channel;
  if not room.nav_visible or room.archived_at is not null then
    raise exception using errcode='22023',message='Choose an active organizational channel';
  end if;
  return room;
end;
$$;

-- Both archive transitions on a navigation row require the same private transaction
-- marker as reordering. Case channels retain their independent lifecycle controls.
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
    if (new.nav_id,new.nav_visible,new.nav_custom) is distinct from (old.nav_id,old.nav_visible,old.nav_custom) then
      raise exception using errcode='42501',message='Navigation identity is fixed';
    end if;
    if (new.nav_parent,new.nav_order) is not distinct from (old.nav_parent,old.nav_order)
      and (old.nav_id is null or new.archived_at is not distinct from old.archived_at) then return new; end if;
    if not old.nav_visible then raise exception using errcode='42501',message='Hidden navigation is fixed'; end if;
  end if;
  select editing_xid=pg_current_xact_id() into permitted from lawyeon_messenger.navigation_revision;
  if permitted is not true then raise exception using errcode='42501',message='Use the navigation controls'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function lawyeon_messenger.channel_lifecycle(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare state jsonb; allowed boolean;
begin
  state:=lawyeon_messenger.room_lifecycle_details(p_channel);
  if exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_id is not null) then
    allowed:=lawyeon_messenger.navigation_admin() and lawyeon_messenger.archivable_navigation_leaf(p_channel);
    state:=state || jsonb_build_object('can_archive',allowed and (state->>'can_archive')::boolean,
      'can_unarchive',allowed and (state->>'can_unarchive')::boolean,'can_leave',false);
  end if;
  return state;
end;
$$;

create or replace function lawyeon_messenger.change_channel_lifecycle(p_channel uuid,p_action text,p_member uuid,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if p_action in ('archive','unarchive','leave')
    and exists(select 1 from lawyeon_messenger.channels where id=p_channel and nav_id is not null) then
    if not lawyeon_messenger.is_member(p_channel,false) then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
    if p_action='leave' then raise exception using errcode='42501',message='Navigation rooms cannot be left'; end if;
    perform 1 from lawyeon_messenger.staff where id=lawyeon_messenger.actor() and enabled and can_manage_staff
      and lawyeon_messenger.navigation_admin() for share;
    if not found then raise exception using errcode='42501',message='Workspace administrator required'; end if;
    -- Serialize with create, move and delete before checking for children. The existing
    -- lifecycle RPC rechecks membership and the room version while holding the room lock.
    update lawyeon_messenger.navigation_revision set editing_xid=pg_current_xact_id();
    if not lawyeon_messenger.archivable_navigation_leaf(p_channel) then
      raise exception using errcode='42501',message='This navigation channel cannot be archived';
    end if;
    result:=lawyeon_messenger.apply_room_lifecycle(p_channel,p_action,p_member,p_version);
    update lawyeon_messenger.navigation_revision set editing_xid=null,
      version=version+case when (result->>'changed')::boolean then 1 else 0 end;
    return result;
  end if;
  return lawyeon_messenger.apply_room_lifecycle(p_channel,p_action,p_member,p_version);
end;
$$;
