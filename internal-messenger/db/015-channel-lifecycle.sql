-- Archiving preserves the room as shared, readable history. Leaving removes only the caller's membership.
alter table lawyeon_messenger.channels
  add column archived_at timestamptz,
  add column archived_by uuid references lawyeon_messenger.staff(id),
  add column lifecycle_version bigint not null default 0 check(lifecycle_version>=0),
  add constraint channels_archive_fields check (
    (archived_at is null)=(archived_by is null) and (archived_at is null or (kind='case' and not is_case_root))
  );

create or replace function lawyeon_messenger.is_member(requested_channel uuid,require_post boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from lawyeon_messenger.channel_members m
    join lawyeon_messenger.channels c on c.id=m.channel_id
    where m.channel_id=requested_channel and m.staff_id=lawyeon_messenger.actor()
      and (not require_post or (m.can_post and c.archived_at is null))
  );
$$;

-- Privileged cloud posting uses a separate identity, so enforce the archive for that path too.
create function lawyeon_messenger.block_archived_message_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare archived timestamptz;
begin
  select c.archived_at into archived from lawyeon_messenger.channels c where c.id=new.channel_id for key share;
  if archived is not null then raise exception using errcode='42501',message='This conversation is archived'; end if;
  return new;
end;
$$;
create trigger block_archived_message_write before insert or update on lawyeon_messenger.messages
for each row execute function lawyeon_messenger.block_archived_message_write();
revoke all on function lawyeon_messenger.block_archived_message_write()
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

create function lawyeon_messenger.bump_membership_version() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    update lawyeon_messenger.channels set lifecycle_version=lifecycle_version+1 where id=new.channel_id;
  else
    update lawyeon_messenger.channels set lifecycle_version=lifecycle_version+1 where id=old.channel_id;
  end if;
  return null;
end;
$$;
create trigger bump_membership_version after insert or delete on lawyeon_messenger.channel_members
for each row execute function lawyeon_messenger.bump_membership_version();
revoke all on function lawyeon_messenger.bump_membership_version()
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

create function lawyeon_messenger.channel_lifecycle(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  room lawyeon_messenger.channels%rowtype;
  eligible boolean;
  admin boolean;
begin
  if not lawyeon_messenger.is_member(p_channel,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  select * into strict room from lawyeon_messenger.channels where id=p_channel;
  eligible:=room.kind='case' and not room.is_case_root;
  admin:=eligible and lawyeon_messenger.can_manage_case_members(p_channel);
  return jsonb_build_object('channel_id',p_channel,'version',room.lifecycle_version,'archived',room.archived_at is not null,
    'archived_at',room.archived_at,'can_archive',admin and room.archived_at is null and
      not exists(select 1 from lawyeon_messenger.channels where parent_id=p_channel),
    'can_unarchive',admin and room.archived_at is not null,'can_remove_members',admin,'can_leave',eligible);
end;
$$;

create function lawyeon_messenger.change_channel_lifecycle(p_channel uuid,p_action text,p_member uuid,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  room lawyeon_messenger.channels%rowtype;
  target uuid;
  state jsonb;
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  if p_action is null or p_action not in ('archive','unarchive','remove','leave') or p_version is null or p_version<0
     or (p_action='remove')<>(p_member is not null) then
    raise exception using errcode='22023',message='Invalid channel action';
  end if;
  select c.* into room from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members m on m.channel_id=c.id
    join lawyeon_messenger.staff s on s.id=m.staff_id and s.enabled
    where c.id=p_channel and s.id=me for update of c for share of m,s;
  if not found then raise exception using errcode='P0002',message='Conversation unavailable'; end if;
  if room.kind<>'case' or room.is_case_root or
     (p_action<>'leave' and not lawyeon_messenger.can_manage_case_members(p_channel)) then
    raise exception using errcode='42501',message='This channel action is unavailable';
  end if;
  state:=lawyeon_messenger.channel_lifecycle(p_channel);
  if p_action='archive' and exists(select 1 from lawyeon_messenger.channels where parent_id=p_channel) then
    raise exception using errcode='42501',message='A group with child rooms cannot be archived';
  end if;
  if p_action='remove' and p_member=me then
    raise exception using errcode='22023',message='Use the leave action for yourself';
  end if;
  if (p_action='archive' and room.archived_at is not null) or (p_action='unarchive' and room.archived_at is null)
     or (p_action='remove' and not exists (
       select 1 from lawyeon_messenger.channel_members where channel_id=p_channel and staff_id=p_member)) then
    return state||jsonb_build_object('changed',false,'conflict',false);
  end if;
  if room.lifecycle_version<>p_version then return state||jsonb_build_object('changed',false,'conflict',true); end if;
  case p_action
    when 'archive' then
      update lawyeon_messenger.channels set archived_at=clock_timestamp(),archived_by=me,
        lifecycle_version=lifecycle_version+1 where id=p_channel;
      delete from lawyeon_messenger.huddle_peers where channel_id=p_channel;
    when 'unarchive' then
      update lawyeon_messenger.channels set archived_at=null,archived_by=null,
        lifecycle_version=lifecycle_version+1 where id=p_channel;
    else
      target:=case when p_action='leave' then me else p_member end;
      delete from lawyeon_messenger.channel_members where channel_id=p_channel and staff_id=target;
      if p_action='leave' then
        return jsonb_build_object('channel_id',p_channel,'left',true,'changed',true,'conflict',false);
      end if;
  end case;
  return lawyeon_messenger.channel_lifecycle(p_channel)||jsonb_build_object('changed',true,'conflict',false);
end;
$$;
revoke all on function lawyeon_messenger.channel_lifecycle(uuid),lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.channel_lifecycle(uuid),lawyeon_messenger.change_channel_lifecycle(uuid,text,uuid,bigint)
  to lawyeon_messenger_runtime;
