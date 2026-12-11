-- Account defaults do not overwrite an explicit per-channel exception.
alter table lawyeon_messenger.delivery_preferences
  add column alert_mode text not null default 'default' check (alert_mode in ('default','all','mentions','mute')),
  add column show_preview boolean not null default true;

create function lawyeon_messenger.notification_settings(p_mode text,p_preview boolean) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor();
begin
  if me is null then raise exception using errcode='42501',message='Sign-in required'; end if;
  if p_mode is null or p_mode not in ('default','all','mentions','mute') or p_preview is null then
    raise exception using errcode='22023',message='Invalid notification preferences';
  end if;
  insert into lawyeon_messenger.delivery_preferences(staff_id,alert_mode,show_preview) values(me,p_mode,p_preview)
  on conflict(staff_id) do update set alert_mode=excluded.alert_mode,show_preview=excluded.show_preview;
end $$;

-- Check an event both when queued and when leased to a device. The worker
-- does not retain a plaintext copy of the preview in a job or in a ticket.
create function lawyeon_messenger.message_alert_allowed(mode text,body text,recipient text,kind text,room uuid,root uuid,member_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select case mode
    when 'mute' then false
    when 'all' then true
    when 'mentions' then lawyeon_messenger.is_display_mention(body,recipient)
    when 'default' then kind in ('direct','group_direct') or lawyeon_messenger.is_display_mention(body,recipient)
      or (root is not null and exists(select 1 from lawyeon_messenger.messages x
          where x.channel_id=room and x.actor_id=member_id and (x.id=root or x.parent_id=root)))
    else false end;
$$;
create or replace function lawyeon_messenger.create_message_notifications() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into lawyeon_messenger.notification_inbox(staff_id,channel_id,message_id)
  select s.id,new.channel_id,new.id from lawyeon_messenger.channel_members cm
    join lawyeon_messenger.staff s on s.id=cm.staff_id and s.enabled
    join lawyeon_messenger.channels c on c.id=cm.channel_id
    left join lawyeon_messenger.channel_alerts a on a.staff_id=s.id and a.channel_id=c.id
    left join lawyeon_messenger.delivery_preferences p on p.staff_id=s.id
  where c.id=new.channel_id and s.id<>new.actor_id and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid
    and new.deleted_at is null and lawyeon_messenger.message_alert_allowed(coalesce(a.mode,p.alert_mode,'default'),new.body,s.display_name,c.kind::text,new.channel_id,new.parent_id,s.id)
  on conflict do nothing;
  return new;
end $$;

-- Replace only the result signature. Existing subscriptions, events and queued jobs stay intact.
drop function lawyeon_messenger.take_push_jobs();
create function lawyeon_messenger.take_push_jobs() returns table(event_id uuid,device_id uuid,lease uuid,endpoint text,p256dh text,auth text,preview_sender text,preview_body text)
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
   and (p.dnd_until is null or p.dnd_until<=clock_timestamp()) and (e.message_id is null or (m.id is not null and m.deleted_at is null))
   and ((q.id is not null and q.revision=e.reminder_revision and q.due_at<=clock_timestamp()) or
        (e.reminder_id is null and lawyeon_messenger.message_alert_allowed(coalesce(a.mode,p.alert_mode,'default'),m.body,s.display_name,c.kind::text,m.channel_id,m.parent_id,s.id)))
  order by j.next_attempt,j.event_id limit 24 for update of j skip locked
 ), updated as (
  update lawyeon_messenger.push_jobs j set lease=gen_random_uuid(),next_attempt=clock_timestamp()+interval '2 minutes',attempts=j.attempts+1
   from chosen x where (j.event_id,j.device_id)=(x.event_id,x.device_id) returning j.event_id,j.device_id,j.lease
 )
 select u.event_id,u.device_id,u.lease,x.endpoint,x.p256dh,x.auth,x.sender,x.preview from updated u join chosen x using(event_id,device_id);
$$;

revoke all on function lawyeon_messenger.take_push_jobs(),
  lawyeon_messenger.notification_settings(text,boolean),
  lawyeon_messenger.message_alert_allowed(text,text,text,text,uuid,uuid,uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.take_push_jobs() to lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.notification_settings(text,boolean) to lawyeon_messenger_runtime;

-- Viewing the main channel must never acknowledge replies in a closed thread.
create table lawyeon_messenger.reply_reads (
  staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  channel_id uuid not null, root_id uuid not null, read_at timestamptz not null, read_id uuid not null,
  primary key(staff_id,channel_id,root_id),
  foreign key(channel_id,root_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
alter table lawyeon_messenger.reply_reads enable row level security;
revoke all on lawyeon_messenger.reply_reads from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
grant select on lawyeon_messenger.reply_reads to lawyeon_messenger_runtime;
create policy own_read_replies on lawyeon_messenger.reply_reads for select to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false));
create index reply_reads_by_root on lawyeon_messenger.reply_reads(channel_id,root_id);
-- Migrate previously recorded positions once. Followed threads have a more
-- precise cursor than the channel. Old replies do not all reappear on upgrade.
insert into lawyeon_messenger.reply_reads(staff_id,channel_id,root_id,read_at,read_id)
select distinct on (cm.staff_id,r.channel_id,r.parent_id) cm.staff_id,r.channel_id,r.parent_id,r.created_at,r.id
  from lawyeon_messenger.messages r join lawyeon_messenger.channel_members cm on cm.channel_id=r.channel_id
  left join lawyeon_messenger.channel_reads cr on cr.staff_id=cm.staff_id and cr.channel_id=cm.channel_id
  left join lawyeon_messenger.followed_threads f on f.staff_id=cm.staff_id and f.channel_id=r.channel_id and f.root_id=r.parent_id
  where r.parent_id is not null and r.created_at<=coalesce(f.seen_through,cr.read_at)
  order by cm.staff_id,r.channel_id,r.parent_id,r.created_at desc,r.id desc;

create function lawyeon_messenger.mark_replies_read(room uuid,root uuid,target uuid) returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor(); stamp timestamptz;
begin
  if me is null or not lawyeon_messenger.is_member(room,false) then
    raise exception using errcode='42501',message='Conversation unavailable';
  end if;
  select m.created_at into strict stamp from lawyeon_messenger.messages m
    where m.channel_id=room and m.parent_id=root and m.id=target;
  insert into lawyeon_messenger.reply_reads as r(staff_id,channel_id,root_id,read_at,read_id)
    values(me,room,root,stamp,target)
    on conflict(staff_id,channel_id,root_id) do update set read_at=excluded.read_at,read_id=excluded.read_id
    where (excluded.read_at,excluded.read_id)>(r.read_at,r.read_id);
  update lawyeon_messenger.followed_threads set seen_through=greatest(seen_through,stamp)
    where staff_id=me and channel_id=room and root_id=root;
end $$;
revoke all on function lawyeon_messenger.mark_replies_read(uuid,uuid,uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.mark_replies_read(uuid,uuid,uuid) to lawyeon_messenger_runtime;
