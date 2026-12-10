-- Governance is opt-in per case. Shared organizational rooms and DMs cannot be exported or placed on hold here.
alter table lawyeon_messenger.channels
  add column matter_hold boolean not null default false,
  add column matter_hold_version bigint not null default 0,
  add column matter_hold_changed_at timestamptz,
  add column matter_hold_changed_by uuid references lawyeon_messenger.staff(id),
  add column matter_history_version bigint not null default 0,
  add constraint hold_actual_case_only check(not matter_hold or sidebar_group='case');

-- A forward is a record in its destination even if its source is later
-- permanently removed. Leave the opaque source ID in private storage. The
-- viewer-specific preview still requires a live original and source membership.
alter table lawyeon_messenger.message_forwards drop constraint message_forwards_source_id_fkey;

-- No remaining member can invite the sole administrator back to a held private
-- case. Keep his access until he explicitly releases the hold.
create function lawyeon_messenger.keep_held_admin_membership() returns trigger
language plpgsql security definer set search_path='' as $$
declare held boolean;
begin
  if exists(select 1 from lawyeon_messenger.staff where id=old.staff_id and enabled and can_manage_staff) then
    select matter_hold into held from lawyeon_messenger.channels where id=old.channel_id for no key update;
    if held then raise exception using errcode='42501',message='Release the case hold before leaving'; end if;
  end if;
  return old;
end;
$$;
create trigger keep_held_admin_membership before delete on lawyeon_messenger.channel_members
for each row execute function lawyeon_messenger.keep_held_admin_membership();

create or replace function lawyeon_messenger.channel_lifecycle(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype; eligible boolean; admin boolean;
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
    'can_unarchive',admin and room.archived_at is not null,'can_remove_members',admin,
    'can_leave',eligible and not (admin and room.matter_hold));
end;
$$;

-- Keep event metadata separate from message history. No email, title, body, or file name is copied into this log.
create table lawyeon_messenger.governance_audit (
  id bigint generated always as identity primary key,
  event text not null,
  occurred_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  channel_id uuid,
  subject_id uuid,
  admin_member_at_event boolean not null,
  export_version bigint
);
create index governance_audit_room on lawyeon_messenger.governance_audit(channel_id,id desc);
alter table lawyeon_messenger.governance_audit enable row level security;
revoke all on lawyeon_messenger.governance_audit from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

create function lawyeon_messenger.keep_audit_log() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception using errcode='42501',message='Audit events are append-only';
end;
$$;
create trigger keep_audit_log before update or delete or truncate on lawyeon_messenger.governance_audit
for each statement execute function lawyeon_messenger.keep_audit_log();

create function lawyeon_messenger.governance_admin(p_channel uuid,p_matter boolean) returns uuid
language plpgsql stable security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor(); classification text;
begin
  if not lawyeon_messenger.is_member(p_channel,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  select sidebar_group into classification from lawyeon_messenger.channels where id=p_channel;
  if classification='direct' or (p_matter and classification<>'case') or
     not exists(select 1 from lawyeon_messenger.staff where id=me and enabled and can_manage_staff) then
    raise exception using errcode='42501',message='Joined case and workspace administrator required';
  end if;
  return me;
end;
$$;

create function lawyeon_messenger.record_governance_event(p_event text,p_channel uuid,p_subject uuid,p_version bigint default null)
returns bigint language plpgsql security definer set search_path='' as $$
declare audit_id bigint;
begin
  insert into lawyeon_messenger.governance_audit(event,actor_id,channel_id,subject_id,admin_member_at_event,export_version)
  values(p_event,lawyeon_messenger.actor(),p_channel,p_subject,exists(
    select 1 from lawyeon_messenger.channel_members m join lawyeon_messenger.staff s on s.id=m.staff_id
    where m.channel_id=p_channel and s.enabled and s.can_manage_staff),p_version) returning id into audit_id;
  return audit_id;
end;
$$;

create function lawyeon_messenger.audit_room_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare label text;
begin
  if tg_op='DELETE' then
    if old.kind<>'direct' then
      if old.matter_hold then raise exception using errcode='42501',message='Case is under legal hold'; end if;
      perform lawyeon_messenger.record_governance_event('room_deleted',old.id,null);
    end if;
    return old;
  end if;
  if new.kind='direct' then return new; end if;
  if tg_op='INSERT' then label:='room_created';
  elsif new.name is distinct from old.name then label:='room_renamed';
  elsif new.archived_at is distinct from old.archived_at then
    label:=case when new.archived_at is null then 'room_unarchived' else 'room_archived' end;
  end if;
  if label is not null then perform lawyeon_messenger.record_governance_event(label,new.id,null); end if;
  return new;
end;
$$;
create trigger governance_room_write after insert or update of name,archived_at on lawyeon_messenger.channels
for each row execute function lawyeon_messenger.audit_room_change();
create trigger governance_room_delete before delete on lawyeon_messenger.channels
for each row execute function lawyeon_messenger.audit_room_change();

create function lawyeon_messenger.audit_membership_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare room uuid; person uuid; label text;
begin
  if tg_op='DELETE' then room:=old.channel_id; person:=old.staff_id;
    label:=case when person=lawyeon_messenger.actor() then 'member_left' else 'member_removed' end;
  else
    room:=new.channel_id; person:=new.staff_id;
    if tg_op='INSERT' then label:='member_added';
    elsif new.can_post is distinct from old.can_post then
      label:=case when new.can_post then 'member_post_enabled' else 'member_post_disabled' end;
    end if;
  end if;
  if label is not null and exists(select 1 from lawyeon_messenger.channels where id=room and kind<>'direct') then
    perform lawyeon_messenger.record_governance_event(label,room,person);
  end if;
  return null;
end;
$$;
create trigger governance_member_change after insert or delete or update of can_post on lawyeon_messenger.channel_members
for each row execute function lawyeon_messenger.audit_membership_change();

create function lawyeon_messenger.audit_staff_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare label text;
begin
  if tg_op='INSERT' then label:='staff_added';
  elsif new.enabled is distinct from old.enabled then label:=case when new.enabled then 'staff_enabled' else 'staff_disabled' end;
  elsif new.can_manage_staff is distinct from old.can_manage_staff then label:='staff_admin_changed';
  end if;
  if label is not null then perform lawyeon_messenger.record_governance_event(label,null,new.id); end if;
  return null;
end;
$$;
create trigger governance_staff_change after insert or update of enabled,can_manage_staff on lawyeon_messenger.staff
for each row execute function lawyeon_messenger.audit_staff_change();

-- A held conversation remains open for new posts. Old evidence cannot be edited or removed through any writer.
create function lawyeon_messenger.keep_held_record() returns trigger
language plpgsql security definer set search_path='' as $$
declare held boolean;
begin
  select matter_hold into held from lawyeon_messenger.channels where id=old.channel_id and sidebar_group='case' for no key update;
  if held then
    if tg_table_name='channel_tasks' and tg_op='UPDATE' then
      -- An access revocation must remain possible. Preserve its old assignee in the metadata log.
      if old.assignee_id is not null and new.assignee_id is null
         and (new.title,new.due_date,new.completed,new.deleted_at) is not distinct from
             (old.title,old.due_date,old.completed,old.deleted_at)
         and not exists(select 1 from lawyeon_messenger.channel_members where channel_id=old.channel_id and staff_id=old.assignee_id) then
        perform lawyeon_messenger.record_governance_event('held_assignee_removed',old.channel_id,old.assignee_id);
        return new;
      end if;
    end if;
    raise exception using errcode='42501',message='Existing case records are under legal hold';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
do $triggers$
declare relation_name text;
begin
  foreach relation_name in array array['messages','message_files','channel_canvases','channel_tasks','work_entries','work_task_lists','work_field_values'] loop
    execute format('create trigger keep_held_record before update or delete on lawyeon_messenger.%I for each row execute function lawyeon_messenger.keep_held_record()',relation_name);
  end loop;
end;
$triggers$;

-- TRUNCATE does not fire row-delete triggers. Guard bulk maintenance too.
-- Database superusers can deliberately disable triggers; this is an application/database
-- control, not an immutable off-platform evidence archive.
create function lawyeon_messenger.block_held_truncate() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from lawyeon_messenger.channels where matter_hold) then
    raise exception using errcode='42501',message='Bulk truncation blocked by an active case hold';
  end if;
  return null;
end;
$$;
do $truncates$
declare relation_name text;
begin
  foreach relation_name in array array['channels','messages','message_files','message_forwards','channel_canvases',
    'channel_tasks','work_entries','work_task_lists','work_field_values'] loop
    execute format('create trigger block_held_truncate before truncate on lawyeon_messenger.%I for each statement execute function lawyeon_messenger.block_held_truncate()',relation_name);
  end loop;
end;
$truncates$;

-- Any committed change to exportable history invalidates an unfinished export; the browser never saves a mixed snapshot.
create function lawyeon_messenger.bump_matter_history() returns trigger
language plpgsql security definer set search_path='' as $$
declare room uuid;
begin
  if tg_op='DELETE' then room:=old.channel_id; else room:=new.channel_id; end if;
  update lawyeon_messenger.channels set matter_history_version=matter_history_version+1 where id=room and sidebar_group='case';
  return null;
end;
$$;
create trigger matter_message_history after insert or update or delete on lawyeon_messenger.messages
for each row execute function lawyeon_messenger.bump_matter_history();
create trigger matter_attachment_history after insert or update or delete on lawyeon_messenger.message_files
for each row execute function lawyeon_messenger.bump_matter_history();

create function lawyeon_messenger.matter_governance(p_channel uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform lawyeon_messenger.governance_admin(p_channel,false);
  return (select jsonb_build_object('id',id,'name',name,'is_case',sidebar_group='case','held',matter_hold,
    'version',matter_hold_version,'changed_at',matter_hold_changed_at) from lawyeon_messenger.channels where id=p_channel);
end;
$$;
create function lawyeon_messenger.set_matter_hold(p_channel uuid,p_enabled boolean,p_version bigint,p_expected_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.governance_admin(p_channel,true); room lawyeon_messenger.channels%rowtype;
begin
  if p_enabled is null or p_version is null or p_version<0 or p_expected_name is null then
    raise exception using errcode='22023',message='Invalid hold request';
  end if;
  select * into strict room from lawyeon_messenger.channels where id=p_channel for update;
  perform lawyeon_messenger.governance_admin(p_channel,true);
  if room.name<>p_expected_name or (room.matter_hold<>p_enabled and room.matter_hold_version<>p_version) then
    return lawyeon_messenger.matter_governance(p_channel)||jsonb_build_object('conflict',true);
  end if;
  if room.matter_hold<>p_enabled then
    update lawyeon_messenger.channels set matter_hold=p_enabled,matter_hold_version=matter_hold_version+1,
      matter_hold_changed_by=me,matter_hold_changed_at=clock_timestamp() where id=p_channel;
    perform lawyeon_messenger.record_governance_event(case when p_enabled then 'hold_applied' else 'hold_released' end,p_channel,null);
  end if;
  return lawyeon_messenger.matter_governance(p_channel)||jsonb_build_object('conflict',false);
end;
$$;

create function lawyeon_messenger.governance_events(p_channel uuid,p_workspace boolean,p_before bigint)
returns table(id bigint,event text,occurred_at timestamptz,channel_id uuid,channel_name text,actor_name text,subject_name text)
language plpgsql stable security definer set search_path='' as $$
begin
  perform lawyeon_messenger.governance_admin(p_channel,false);
  return query select e.id,e.event,e.occurred_at,e.channel_id,c.name,a.display_name,t.display_name
    from lawyeon_messenger.governance_audit e
    left join lawyeon_messenger.channels c on c.id=e.channel_id
    left join lawyeon_messenger.staff a on a.id=e.actor_id
    left join lawyeon_messenger.staff t on t.id=e.subject_id
    where (p_before is null or e.id<p_before) and (
      (not p_workspace and e.channel_id=p_channel) or
      (p_workspace and (e.channel_id is null or lawyeon_messenger.is_member(e.channel_id,false)
                        or (c.id is null and e.admin_member_at_event))))
    order by e.id desc limit 51;
end;
$$;

create function lawyeon_messenger.begin_matter_export(p_channel uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare room lawyeon_messenger.channels%rowtype; ticket bigint;
begin
  perform lawyeon_messenger.governance_admin(p_channel,true);
  select * into strict room from lawyeon_messenger.channels where id=p_channel for share;
  perform lawyeon_messenger.governance_admin(p_channel,true);
  ticket:=lawyeon_messenger.record_governance_event('history_export_requested',room.id,null,room.matter_history_version);
  return jsonb_build_object('ticket',ticket::text,'channel_id',room.id,'channel_name',room.name,'requested_at',clock_timestamp());
end;
$$;
create function lawyeon_messenger.matter_export_page(p_channel uuid,p_ticket bigint,p_after uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid:=lawyeon_messenger.governance_admin(p_channel,true);
  current_version bigint; permitted_version bigint; after_at timestamptz; rows_json jsonb;
begin
  select matter_history_version into strict current_version from lawyeon_messenger.channels where id=p_channel for share;
  perform lawyeon_messenger.governance_admin(p_channel,true);
  select export_version into permitted_version from lawyeon_messenger.governance_audit
    where id=p_ticket and channel_id=p_channel and actor_id=me and event='history_export_requested';
  if not found then raise exception using errcode='P0002',message='Export unavailable'; end if;
  if permitted_version<>current_version then raise exception using errcode='23505',message='Conversation changed during export'; end if;
  if p_after is not null then
    select created_at into after_at from lawyeon_messenger.messages where channel_id=p_channel and id=p_after;
    if not found then raise exception using errcode='22023',message='Invalid export cursor'; end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(page) order by page.created_at,page.id),'[]'::jsonb) into rows_json from (
    select m.id,m.parent_id,m.created_at,m.edited_at,m.deleted_at,m.display_author,
      lawyeon_messenger.visible_author(p_channel,m.id) as author,
      exists(select 1 from lawyeon_messenger.message_forwards fw where fw.message_id=m.id) as forwarded,
      case when m.deleted_at is not null then null when m.attachment_only then '' else m.body end as body,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'size',f.size) order by f.position)
        from lawyeon_messenger.message_files f where f.channel_id=p_channel and f.message_id=m.id and m.deleted_at is null),'[]'::jsonb) as files
    from lawyeon_messenger.messages m where m.channel_id=p_channel
      and (p_after is null or (m.created_at,m.id)>(after_at,p_after))
    order by m.created_at,m.id limit 51
  ) page;
  if jsonb_array_length(rows_json)>50 then
    return jsonb_build_object('messages',rows_json-50,'next',rows_json->49->>'id');
  end if;
  return jsonb_build_object('messages',rows_json,'next',null);
end;
$$;

revoke all on function lawyeon_messenger.keep_held_admin_membership(),lawyeon_messenger.governance_admin(uuid,boolean),
  lawyeon_messenger.keep_audit_log(),lawyeon_messenger.block_held_truncate(),
  lawyeon_messenger.record_governance_event(text,uuid,uuid,bigint),lawyeon_messenger.audit_room_change(),
  lawyeon_messenger.audit_membership_change(),lawyeon_messenger.audit_staff_change(),lawyeon_messenger.keep_held_record(),
  lawyeon_messenger.bump_matter_history() from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
revoke all on function lawyeon_messenger.matter_governance(uuid),lawyeon_messenger.set_matter_hold(uuid,boolean,bigint,text),
  lawyeon_messenger.governance_events(uuid,boolean,bigint),lawyeon_messenger.begin_matter_export(uuid),
  lawyeon_messenger.matter_export_page(uuid,bigint,uuid) from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.matter_governance(uuid),lawyeon_messenger.set_matter_hold(uuid,boolean,bigint,text),
  lawyeon_messenger.governance_events(uuid,boolean,bigint),lawyeon_messenger.begin_matter_export(uuid),
  lawyeon_messenger.matter_export_page(uuid,bigint,uuid) to lawyeon_messenger_runtime;
