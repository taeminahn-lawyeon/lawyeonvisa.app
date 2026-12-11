-- 007 keeps a tombstone for retention. Normal reads exclude the whole removed
-- thread, including files (007), notifications (021) and search results (022).
set local lock_timeout='4s';
create index messages_deleted_page on lawyeon_messenger.messages(channel_id,deleted_at desc,id desc)
  where deleted_at is not null;

-- A direct subquery of messages in its own policy would recurse. The only
-- runtime-callable predicate checks membership before disclosing a root's state.
create function lawyeon_messenger.live_root(room uuid,root uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from lawyeon_messenger.messages m where m.channel_id=room and m.id=root
    and m.parent_id is null and m.deleted_at is null);
$$;
create function lawyeon_messenger.member_live_root(room uuid,root uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.is_member(room,false) and lawyeon_messenger.live_root(room,root);
$$;
revoke all on function lawyeon_messenger.live_root(uuid,uuid),lawyeon_messenger.member_live_root(uuid,uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.member_live_root(uuid,uuid) to lawyeon_messenger_runtime;
create policy only_live_messages on lawyeon_messenger.messages as restrictive for select
  to lawyeon_messenger_runtime using(deleted_at is null and
    (parent_id is null or lawyeon_messenger.member_live_root(channel_id,parent_id)));
create policy live_drafts on lawyeon_messenger.message_drafts as restrictive for select
  to lawyeon_messenger_runtime using(parent_id is null or lawyeon_messenger.member_live_root(channel_id,parent_id));
create policy live_follows on lawyeon_messenger.followed_threads as restrictive for select
  to lawyeon_messenger_runtime using(lawyeon_messenger.member_live_root(channel_id,root_id));
create policy live_reminders on lawyeon_messenger.delivery_queue as restrictive for select
  to lawyeon_messenger_runtime using(message_id is null or exists(
    select from lawyeon_messenger.messages m where m.id=delivery_queue.message_id and m.channel_id=delivery_queue.channel_id));
create policy live_reactions on lawyeon_messenger.reactions as restrictive for all
  to lawyeon_messenger_runtime using(exists(
    select from lawyeon_messenger.messages m where m.id=reactions.message_id and m.channel_id=reactions.channel_id));

-- Check all writers, including privileged Relo and workflow posts. FOR SHARE
-- serializes a reply with deletion of the root, including concurrent transactions.
create function lawyeon_messenger.require_open_thread() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from lawyeon_messenger.messages m where m.id=new.parent_id and m.channel_id=new.channel_id
    and m.parent_id is null and m.deleted_at is null for share;
  if not found then raise exception using errcode='P0002',message='Thread unavailable'; end if;
  return new;
end $$;
create trigger require_open_thread before insert on lawyeon_messenger.messages
  for each row when (new.parent_id is not null) execute function lawyeon_messenger.require_open_thread();

-- Do not overwrite someone else's text or remove attachments at this stage.
-- 031 rechecks deleted_at before delivery. Mark old alerts read as well so the
-- push worker can retire pending jobs without leasing a hidden preview.
create function lawyeon_messenger.hide_deleted_thread() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.parent_id is null then
    update lawyeon_messenger.messages set deleted_at=new.deleted_at,revision=revision+1
      where channel_id=new.channel_id and parent_id=new.id and deleted_at is null;
  end if;
  delete from lawyeon_messenger.message_pins where message_id=new.id;
  delete from lawyeon_messenger.message_saves where message_id=new.id;
  delete from lawyeon_messenger.reactions where message_id=new.id;
  update lawyeon_messenger.notification_inbox set read_at=clock_timestamp()
    where channel_id=new.channel_id and message_id=new.id and read_at is null;
  return null;
end $$;
create trigger hide_deleted_thread after update of deleted_at on lawyeon_messenger.messages
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function lawyeon_messenger.hide_deleted_thread();

-- A channel cursor is an ordering key, just like reply_reads.read_id in 031.
-- Keep the exact timestamp and UUID when its message is permanently removed.
-- Retain channel cleanup and validate new keys while their message still exists.
alter table lawyeon_messenger.channel_reads
  drop constraint channel_reads_channel_id_read_id_fkey,
  add foreign key(channel_id) references lawyeon_messenger.channels(id) on delete cascade;
create function lawyeon_messenger.check_read_position() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if not exists(select from lawyeon_messenger.messages m where m.id=new.read_id and m.channel_id=new.channel_id
                and m.created_at=new.read_at) then
    raise exception using errcode='P0002',message='Read position unavailable';
  end if;
  return new;
end $$;
create trigger check_read_position before insert or update of read_id,read_at on lawyeon_messenger.channel_reads
  for each row execute function lawyeon_messenger.check_read_position();
revoke all on function lawyeon_messenger.require_open_thread(),lawyeon_messenger.hide_deleted_thread(),
  lawyeon_messenger.check_read_position()
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;

-- A draft is private, but a deleted thread is no longer a valid composer.
create or replace function lawyeon_messenger.draft_actor(p_channel uuid,p_parent uuid,p_post boolean)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor();
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,p_post)
    or (p_parent is not null and not lawyeon_messenger.live_root(p_channel,p_parent)) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  return me;
end $$;

-- Only joined administrators, including in their own DMs. Never report text,
-- file names, object keys or a child that is already included with its root.
create function lawyeon_messenger.deleted_messages(p_channel uuid,p_before timestamptz,p_before_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare held boolean; items jsonb; cursor_key jsonb;
begin
  select c.matter_hold into held from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members cm on cm.channel_id=c.id
    join lawyeon_messenger.staff s on s.id=cm.staff_id
    where c.id=p_channel and s.id=lawyeon_messenger.actor() and s.enabled and s.can_manage_staff;
  if not found then raise exception using errcode='42501',message='Joined administrator required'; end if;
  if (p_before is null)<>(p_before_id is null) or not isfinite(p_before) then
    raise exception using errcode='22023',message='Invalid cursor';
  end if;
  select coalesce(jsonb_agg(to_jsonb(page) order by page.deleted_at desc,page.id desc),'[]'::jsonb) into items
  from (
    select m.id,m.channel_id,m.parent_id,m.created_at,m.deleted_at,
      lawyeon_messenger.visible_author(p_channel,m.id) author_name,m.revision,
      (select count(*) from lawyeon_messenger.messages r where r.channel_id=p_channel and r.parent_id=m.id) replies,
      (select count(*) from lawyeon_messenger.message_files f
        join lawyeon_messenger.messages fm on fm.id=f.message_id
        where fm.channel_id=p_channel and (fm.id=m.id or fm.parent_id=m.id)) files
    from lawyeon_messenger.messages m
    where m.channel_id=p_channel and m.deleted_at is not null
      and (m.parent_id is null or lawyeon_messenger.live_root(p_channel,m.parent_id))
      and (p_before is null or (m.deleted_at,m.id)<(p_before,p_before_id))
    order by m.deleted_at desc,m.id desc limit 51
  ) page;
  if jsonb_array_length(items)>50 then
    items:=items-50;
    cursor_key:=jsonb_build_object('before',items->49->'deleted_at','before_id',items->49->'id');
  end if;
  return jsonb_build_object('items',items,'next',cursor_key,'held',held);
end $$;

-- Recheck live membership, hold, item and revision inside the deleting
-- transaction. No general DELETE grant. The file FK invokes 032's durable queue.
create function lawyeon_messenger.purge_deleted_message(p_channel uuid,p_message uuid,p_revision integer)
returns void language plpgsql security definer set search_path='' as $$
declare held boolean; item lawyeon_messenger.messages%rowtype;
begin
  select c.matter_hold into held from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members cm on cm.channel_id=c.id
    join lawyeon_messenger.staff s on s.id=cm.staff_id
    where c.id=p_channel and s.id=lawyeon_messenger.actor() and s.enabled and s.can_manage_staff
    for no key update of c for share of s,cm;
  if not found then raise exception using errcode='42501',message='Joined administrator required'; end if;
  if held then raise exception using errcode='42501',message='Existing case records are under legal hold'; end if;
  select * into item from lawyeon_messenger.messages where channel_id=p_channel and id=p_message for update;
  if not found or (item.parent_id is not null and not lawyeon_messenger.live_root(p_channel,item.parent_id)) then
    raise exception using errcode='P0002',message='Deleted item unavailable';
  end if;
  if item.deleted_at is null then raise exception using errcode='22023',message='Remove the message first'; end if;
  if item.revision is distinct from p_revision then raise exception using errcode='23505',message='Deleted item changed'; end if;
  delete from lawyeon_messenger.messages where channel_id=p_channel and parent_id=p_message;
  delete from lawyeon_messenger.messages where channel_id=p_channel and id=p_message;
  perform lawyeon_messenger.record_governance_event('message_purged',p_channel,p_message);
end $$;
revoke all on function lawyeon_messenger.deleted_messages(uuid,timestamptz,uuid),
  lawyeon_messenger.purge_deleted_message(uuid,uuid,integer)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.deleted_messages(uuid,timestamptz,uuid),
  lawyeon_messenger.purge_deleted_message(uuid,uuid,integer) to lawyeon_messenger_runtime;

-- Older databases can still contain undeleted replies under removed roots.
-- Protect privileged reads too, without rewriting archived or held history.
create or replace function lawyeon_messenger.forward_previews(p_messages uuid[])
returns table(message_id uuid,preview jsonb) language sql stable security definer set search_path='' as $$
  select f.message_id,case when src.id is null then jsonb_build_object('available',false)
    else jsonb_build_object('available',true,'id',src.id,'channel_id',src.channel_id,'root_id',coalesce(src.parent_id,src.id),
      'author_name',lawyeon_messenger.visible_author(src.channel_id,src.id),'created_at',src.created_at,
      'body',case when src.attachment_only then '' else left(src.body,480) end,
      'truncated',not src.attachment_only and char_length(src.body)>480,
      'files',coalesce((select jsonb_agg(mf.name order by mf.position) from lawyeon_messenger.message_files mf
        where mf.message_id=src.id),'[]'::jsonb)) end
  from lawyeon_messenger.message_forwards f
  join lawyeon_messenger.messages dst on dst.id=f.message_id and dst.deleted_at is null
    and (dst.parent_id is null or lawyeon_messenger.live_root(dst.channel_id,dst.parent_id))
  left join lawyeon_messenger.messages src on src.id=f.source_id and src.deleted_at is null
    and (src.parent_id is null or lawyeon_messenger.live_root(src.channel_id,src.parent_id))
    and lawyeon_messenger.is_member(src.channel_id,false)
  where f.message_id=any(p_messages) and cardinality(p_messages)<=201 and lawyeon_messenger.is_member(dst.channel_id,false);
$$;

create or replace function lawyeon_messenger.matter_export_page(p_channel uuid,p_ticket bigint,p_after uuid)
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
    select m.id,m.parent_id,m.created_at,m.edited_at,coalesce(m.deleted_at,root.deleted_at) as deleted_at,m.display_author,
      lawyeon_messenger.visible_author(p_channel,m.id) as author,
      exists(select 1 from lawyeon_messenger.message_forwards fw where fw.message_id=m.id) as forwarded,
      case when m.deleted_at is not null or root.deleted_at is not null then null when m.attachment_only then '' else m.body end as body,
      coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'size',f.size) order by f.position)
        from lawyeon_messenger.message_files f where f.channel_id=p_channel and f.message_id=m.id and m.deleted_at is null and root.deleted_at is null),'[]'::jsonb) as files
    from lawyeon_messenger.messages m left join lawyeon_messenger.messages root
      on root.channel_id=m.channel_id and root.id=m.parent_id where m.channel_id=p_channel
      and (p_after is null or (m.created_at,m.id)>(after_at,p_after))
    order by m.created_at,m.id limit 51
  ) page;
  if jsonb_array_length(rows_json)>50 then
    return jsonb_build_object('messages',rows_json-50,'next',rows_json->49->>'id');
  end if;
  return jsonb_build_object('messages',rows_json,'next',null);
end;
$$;

create or replace function lawyeon_messenger.capture_due_reminders(owner_id uuid) returns void
language sql security definer set search_path='' as $$
 insert into lawyeon_messenger.notification_inbox(staff_id,channel_id,message_id,reminder_id,reminder_revision)
 select q.staff_id,q.channel_id,q.message_id,q.id,q.revision from lawyeon_messenger.delivery_queue q
 join lawyeon_messenger.channel_members cm on cm.staff_id=q.staff_id and cm.channel_id=q.channel_id
 join lawyeon_messenger.staff s on s.id=q.staff_id and s.enabled
 where q.kind='reminder' and q.due_at<=clock_timestamp() and (owner_id is null or owner_id=q.staff_id)
 and (q.message_id is null or exists(select 1 from lawyeon_messenger.messages m where m.id=q.message_id and m.deleted_at is null
   and (m.parent_id is null or lawyeon_messenger.live_root(m.channel_id,m.parent_id))))
 on conflict do nothing;
$$;

create or replace function lawyeon_messenger.take_push_jobs() returns table(event_id uuid,device_id uuid,lease uuid,endpoint text,p256dh text,auth text,preview_sender text,preview_body text)
language sql security definer set search_path='' as $$
 with chosen as (
  select j.event_id,j.device_id,d.endpoint,d.p256dh,d.auth,
   case when e.reminder_id is null and coalesce(p.show_preview,true) then
     case m.display_author when 'relo' then 'Relo' when 'workflow' then '워크플로 · '||m.workflow_label else author.display_name end end as sender,
   case when e.reminder_id is null and coalesce(p.show_preview,true) then
     left(coalesce(nullif(btrim(m.body),''),'첨부파일'),140) end as preview
  from lawyeon_messenger.push_jobs j
  join lawyeon_messenger.push_devices d on d.id=j.device_id
  join lawyeon_messenger.notification_inbox e on e.id=j.event_id and e.staff_id=d.staff_id and e.read_at is null
  join lawyeon_messenger.staff s on s.id=e.staff_id and s.enabled
  join lawyeon_messenger.channel_members cm on cm.channel_id=e.channel_id and cm.staff_id=e.staff_id
  left join lawyeon_messenger.channel_alerts a on a.channel_id=cm.channel_id and a.staff_id=cm.staff_id
  left join lawyeon_messenger.delivery_preferences p on p.staff_id=cm.staff_id
  left join lawyeon_messenger.messages m on m.channel_id=e.channel_id and m.id=e.message_id
  left join lawyeon_messenger.staff author on author.id=m.actor_id
  left join lawyeon_messenger.channels c on c.id=e.channel_id
  left join lawyeon_messenger.delivery_queue q on q.id=e.reminder_id
  where j.attempts<5 and j.next_attempt<=clock_timestamp() and e.created_at>clock_timestamp()-interval '1 day'
   and (p.dnd_until is null or p.dnd_until<=clock_timestamp()) and (e.message_id is null or (m.id is not null and m.deleted_at is null
     and (m.parent_id is null or lawyeon_messenger.live_root(m.channel_id,m.parent_id))))
   and ((q.id is not null and q.revision=e.reminder_revision and q.due_at<=clock_timestamp()) or
        (e.reminder_id is null and lawyeon_messenger.message_alert_allowed(coalesce(a.mode,p.alert_mode,'default'),m.body,s.display_name,c.kind::text,m.channel_id,m.parent_id,s.id)))
  order by j.next_attempt,j.event_id limit 24 for update of j skip locked
 ), updated as (
  update lawyeon_messenger.push_jobs j set lease=gen_random_uuid(),next_attempt=clock_timestamp()+interval '2 minutes',attempts=j.attempts+1
   from chosen x where (j.event_id,j.device_id)=(x.event_id,x.device_id) returning j.event_id,j.device_id,j.lease
 )
 select u.event_id,u.device_id,u.lease,x.endpoint,x.p256dh,x.auth,x.sender,x.preview from updated u join chosen x using(event_id,device_id);
$$;
