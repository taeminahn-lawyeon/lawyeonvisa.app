-- The browser application may see only its own inbox. Subscription credentials, device endpoints,
-- encryption material and worker tickets are never exposed through the public Data API.
create table lawyeon_messenger.push_keys (
  singleton boolean primary key default true check(singleton),
  public_key text not null, wrapped_private text not null
);
create table lawyeon_messenger.push_devices (
  id uuid primary key default gen_random_uuid(), staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  endpoint text unique not null, p256dh text not null, auth text not null, unique(p256dh,auth)
);
create index push_device_owner on lawyeon_messenger.push_devices(staff_id);
create table lawyeon_messenger.notification_inbox (
  id uuid primary key default gen_random_uuid(), staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade, message_id uuid,
  reminder_id uuid references lawyeon_messenger.delivery_queue(id) on delete cascade, reminder_revision integer,
  created_at timestamptz not null default clock_timestamp(), read_at timestamptz,
  foreign key(channel_id,message_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade,
  check(message_id is not null or reminder_id is not null)
);
create unique index inbox_one_message on lawyeon_messenger.notification_inbox(staff_id,message_id) where reminder_id is null;
create unique index inbox_one_reminder_revision on lawyeon_messenger.notification_inbox(reminder_id,reminder_revision) where reminder_id is not null;
create index notification_inbox_person on lawyeon_messenger.notification_inbox(staff_id,created_at desc,id desc);
create table lawyeon_messenger.push_jobs(
  event_id uuid not null references lawyeon_messenger.notification_inbox(id) on delete cascade,
  device_id uuid not null references lawyeon_messenger.push_devices(id) on delete cascade,
  attempts integer not null default 0, next_attempt timestamptz not null default clock_timestamp(),
  lease uuid, primary key(event_id,device_id)
);
create index push_work_due on lawyeon_messenger.push_jobs(next_attempt);
create table lawyeon_messenger.push_tickets(
  ticket_hash bytea primary key, expires timestamptz not null
);
alter table lawyeon_messenger.push_keys enable row level security;
alter table lawyeon_messenger.push_devices enable row level security;
alter table lawyeon_messenger.notification_inbox enable row level security;
alter table lawyeon_messenger.push_jobs enable row level security;
alter table lawyeon_messenger.push_tickets enable row level security;
revoke all on lawyeon_messenger.push_keys,lawyeon_messenger.push_devices,lawyeon_messenger.notification_inbox,
 lawyeon_messenger.push_jobs,lawyeon_messenger.push_tickets from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
grant select on lawyeon_messenger.notification_inbox to lawyeon_messenger_runtime;
create policy own_visible_events on lawyeon_messenger.notification_inbox for select to lawyeon_messenger_runtime
 using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false)
   and (message_id is null or exists(select 1 from lawyeon_messenger.messages m where m.id=message_id and m.deleted_at is null))
   and (reminder_id is null or exists(select 1 from lawyeon_messenger.delivery_queue q
      where q.id=reminder_id and q.revision=reminder_revision and q.due_at<=now())));

create function lawyeon_messenger.is_display_mention(body text,name text) returns boolean
language plpgsql immutable strict set search_path='' as $$
declare rest text:=body; n integer; token text:='@'||name; before_char text; after_char text;
begin
 if name='' then return false;end if;
 loop
  n:=strpos(rest,token);if n=0 then return false;end if;
  before_char:=case when n>1 then substr(rest,n-1,1) else '' end;
  after_char:=substr(rest,n+length(token),1);
  if before_char !~ '[[:alnum:]_.@가-힣]' and after_char !~ '[[:alnum:]_가-힣]' then return true;end if;
  rest:=substr(rest,n+length(token));
 end loop;
end $$;

create function lawyeon_messenger.create_message_notifications() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into lawyeon_messenger.notification_inbox(staff_id,channel_id,message_id)
 select s.id,new.channel_id,new.id from lawyeon_messenger.channel_members cm
 join lawyeon_messenger.staff s on s.id=cm.staff_id and s.enabled
 join lawyeon_messenger.channels c on c.id=cm.channel_id
 left join lawyeon_messenger.channel_alerts a on a.staff_id=s.id and a.channel_id=c.id
 where c.id=new.channel_id and s.id<>new.actor_id and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid
   and coalesce(a.mode,'default')<>'mute' and (a.mode='all' or lawyeon_messenger.is_display_mention(new.body,s.display_name)
    or (a.mode is null and (c.kind='direct' or (new.parent_id is not null and exists(
      select 1 from lawyeon_messenger.messages p where p.channel_id=new.channel_id and p.actor_id=s.id
       and (p.id=new.parent_id or p.parent_id=new.parent_id)))))) on conflict do nothing;
 return new;
end $$;
create trigger record_team_notification after insert on lawyeon_messenger.messages
 for each row execute function lawyeon_messenger.create_message_notifications();
create function lawyeon_messenger.queue_device_notification() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 insert into lawyeon_messenger.push_jobs(event_id,device_id)
 select new.id,d.id from lawyeon_messenger.push_devices d where d.staff_id=new.staff_id;
 return new;
end $$;
create trigger queue_for_subscribed_devices after insert on lawyeon_messenger.notification_inbox
 for each row execute function lawyeon_messenger.queue_device_notification();
create function lawyeon_messenger.capture_due_reminders(owner_id uuid) returns void
language sql security definer set search_path='' as $$
 insert into lawyeon_messenger.notification_inbox(staff_id,channel_id,message_id,reminder_id,reminder_revision)
 select q.staff_id,q.channel_id,q.message_id,q.id,q.revision from lawyeon_messenger.delivery_queue q
 join lawyeon_messenger.channel_members cm on cm.staff_id=q.staff_id and cm.channel_id=q.channel_id
 join lawyeon_messenger.staff s on s.id=q.staff_id and s.enabled
 where q.kind='reminder' and q.due_at<=clock_timestamp() and (owner_id is null or owner_id=q.staff_id)
 and (q.message_id is null or exists(select 1 from lawyeon_messenger.messages m where m.id=q.message_id and m.deleted_at is null))
 on conflict do nothing;
$$;
create function lawyeon_messenger.refresh_own_reminders() returns void
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor();
begin if me is not null then perform lawyeon_messenger.capture_due_reminders(me);end if;end $$;
create function lawyeon_messenger.read_notifications(event uuid) returns void
language sql security definer set search_path='' as $$
 update lawyeon_messenger.notification_inbox n set read_at=clock_timestamp()
 where n.staff_id=lawyeon_messenger.actor() and n.read_at is null and (event is null or n.id=event)
   and lawyeon_messenger.is_member(n.channel_id,false);
$$;
create function lawyeon_messenger.push_device(op text,target text,public_point text,secret text) returns boolean
language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor(); owner_id uuid;
begin
 if me is null then raise exception using errcode='42501',message='Sign in required';end if;
 if target is null or length(target)>2048 or strpos(target,chr(92))>0 or target ~ '[[:cntrl:][:space:]#]' or
    target !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/.+' then
   raise exception using errcode='22023',message='Invalid device';
 end if;
 if op='status' then return exists(select 1 from lawyeon_messenger.push_devices where endpoint=target and staff_id=me);end if;
 if op='remove' then delete from lawyeon_messenger.push_devices where staff_id=me and endpoint=target; return false;end if;
 if op is distinct from 'register' or public_point !~ '^[A-Za-z0-9_-]{87}$' or secret !~ '^[A-Za-z0-9_-]{22}$'
     or public_point is null or secret is null then raise exception using errcode='22023',message='Invalid subscription';end if;
 insert into lawyeon_messenger.push_devices(staff_id,endpoint,p256dh,auth) values(me,target,public_point,secret)
 on conflict(endpoint) do update set p256dh=excluded.p256dh,auth=excluded.auth where lawyeon_messenger.push_devices.staff_id=me
 returning staff_id into owner_id;
 if owner_id is null then raise exception using errcode='23505',message='Remove the previous device subscription';end if;
 return true;
end $$;
create function lawyeon_messenger.push_worker_ready() returns boolean
language plpgsql stable security definer set search_path='' as $$
declare yes boolean;
begin
 if to_regclass('cron.job') is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null
    or to_regclass('vault.decrypted_secrets') is null then return false;end if;
 execute 'select exists(select 1 from cron.job where active and database=current_database() and jobname=$1)' into yes using 'lawyeon-messenger-web-push';
 return yes;
end $$;
-- A separate, stable Vault secret protects the private key through Google/session credential rotation.
do $$ begin
 if to_regclass('vault.decrypted_secrets') is not null then
   if not exists(select 1 from vault.secrets where name='lawyeon_messenger_vapid_wrap_v1') then
     perform vault.create_secret(encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex'),
       'lawyeon_messenger_vapid_wrap_v1','Messenger device notification encryption');
   end if;
 end if;
end $$;
create function lawyeon_messenger.push_wrapping_seed() returns text language plpgsql security definer set search_path='' as $$
declare seed text;
begin
 select decrypted_secret into strict seed from vault.decrypted_secrets where name='lawyeon_messenger_vapid_wrap_v1';
 return seed;
end $$;
-- Private material is available only to the server connection, outside its per-user SET LOCAL ROLE.
create function lawyeon_messenger.push_key_material(pub text,ciphertext text) returns table(public_key text,wrapped_private text)
language plpgsql security definer set search_path='' as $$
begin
 if pub is not null and ciphertext is not null then
  insert into lawyeon_messenger.push_keys(singleton,public_key,wrapped_private) values(true,pub,ciphertext) on conflict do nothing;
 end if;
 return query select k.public_key,k.wrapped_private from lawyeon_messenger.push_keys k where singleton;
end $$;
create function lawyeon_messenger.start_push_dispatch(ticket text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if ticket is null or ticket !~ '^[0-9a-f]{64}$' then return false;end if;
 delete from lawyeon_messenger.push_tickets where ticket_hash=sha256(convert_to(ticket,'UTF8')) and expires>clock_timestamp();
 return found;
end $$;
create function lawyeon_messenger.take_push_jobs() returns table(event_id uuid,device_id uuid,lease uuid,endpoint text,p256dh text,auth text)
language sql security definer set search_path='' as $$
 with chosen as (
  select j.event_id,j.device_id,d.endpoint,d.p256dh,d.auth from lawyeon_messenger.push_jobs j
  join lawyeon_messenger.push_devices d on d.id=j.device_id
  join lawyeon_messenger.notification_inbox e on e.id=j.event_id and e.staff_id=d.staff_id and e.read_at is null
  join lawyeon_messenger.staff s on s.id=e.staff_id and s.enabled
  join lawyeon_messenger.channel_members cm on cm.channel_id=e.channel_id and cm.staff_id=e.staff_id
  left join lawyeon_messenger.channel_alerts a on a.channel_id=cm.channel_id and a.staff_id=cm.staff_id
  left join lawyeon_messenger.delivery_preferences p on p.staff_id=cm.staff_id
  left join lawyeon_messenger.messages m on m.channel_id=e.channel_id and m.id=e.message_id
  left join lawyeon_messenger.channels c on c.id=e.channel_id
  left join lawyeon_messenger.delivery_queue q on q.id=e.reminder_id
  where j.attempts<5 and j.next_attempt<=clock_timestamp() and e.created_at>clock_timestamp()-interval '1 day'
   and (p.dnd_until is null or p.dnd_until<=clock_timestamp()) and (e.message_id is null or (m.id is not null and m.deleted_at is null))
   and ((q.id is not null and q.revision=e.reminder_revision and q.due_at<=clock_timestamp()) or
        (e.reminder_id is null and coalesce(a.mode,'default')<>'mute' and (a.mode='all' or lawyeon_messenger.is_display_mention(m.body,s.display_name)
          or (a.mode is null and (c.kind='direct' or (m.parent_id is not null and exists(select 1 from lawyeon_messenger.messages r
             where r.channel_id=m.channel_id and r.actor_id=s.id and (r.id=m.parent_id or r.parent_id=m.parent_id))))))))
  order by j.next_attempt,j.event_id limit 24 for update of j skip locked
 ), updated as (
  update lawyeon_messenger.push_jobs j set lease=gen_random_uuid(),next_attempt=clock_timestamp()+interval '2 minutes',attempts=j.attempts+1
   from chosen x where (j.event_id,j.device_id)=(x.event_id,x.device_id) returning j.event_id,j.device_id,j.lease
 )
 select u.event_id,u.device_id,u.lease,x.endpoint,x.p256dh,x.auth from updated u join chosen x using(event_id,device_id);
$$;
create function lawyeon_messenger.finish_push_job(event uuid,device uuid,token uuid,result text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from lawyeon_messenger.push_jobs j where j.event_id=event and j.device_id=device and j.lease=token for update) then return;end if;
 if result='gone' then delete from lawyeon_messenger.push_devices where id=device;
 elsif result='ok' then delete from lawyeon_messenger.push_jobs where event_id=event and device_id=device;
 else update lawyeon_messenger.push_jobs j set lease=null,next_attempt=clock_timestamp()+make_interval(mins=>least(30,2*j.attempts))
   where j.event_id=event and j.device_id=device;end if;
end $$;
create function lawyeon_messenger.push_tick() returns void language plpgsql security definer set search_path='' as $$
declare ticket text;
begin
 perform lawyeon_messenger.capture_due_reminders(null);
 delete from lawyeon_messenger.push_tickets where expires<=clock_timestamp();
 delete from lawyeon_messenger.push_jobs j using lawyeon_messenger.notification_inbox n where n.id=j.event_id
 and (n.read_at is not null or n.created_at<=clock_timestamp()-interval '1 day' or (j.attempts>=5 and j.next_attempt<=clock_timestamp()));
 if not exists(select 1 from lawyeon_messenger.push_jobs j where j.next_attempt<=clock_timestamp()) then return;end if;
 ticket:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
 insert into lawyeon_messenger.push_tickets values(sha256(convert_to(ticket,'UTF8')),clock_timestamp()+interval '2 minutes');
 perform net.http_post(url:='https://gqistzsergddnpcvuzba.supabase.co/functions/v1/lawyeon-messenger/push-worker',
   body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=25000);
end $$;
do $grants$
declare signature text;
begin
 foreach signature in array array['is_display_mention(text,text)','create_message_notifications()','queue_device_notification()',
 'capture_due_reminders(uuid)','refresh_own_reminders()','read_notifications(uuid)','push_device(text,text,text,text)','push_worker_ready()',
 'push_key_material(text,text)','push_wrapping_seed()','start_push_dispatch(text)','take_push_jobs()','finish_push_job(uuid,uuid,uuid,text)','push_tick()'] loop
  execute 'revoke all on function lawyeon_messenger.'||signature||' from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge';
 end loop;
end $grants$;
grant execute on function lawyeon_messenger.refresh_own_reminders(),lawyeon_messenger.read_notifications(uuid),
 lawyeon_messenger.push_device(text,text,text,text),lawyeon_messenger.push_worker_ready() to lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.push_key_material(text,text),lawyeon_messenger.push_wrapping_seed(),lawyeon_messenger.start_push_dispatch(text),
 lawyeon_messenger.take_push_jobs(),lawyeon_messenger.finish_push_job(uuid,uuid,uuid,text) to lawyeon_messenger_edge;
do $$ begin
 if to_regprocedure('cron.schedule(text,text,text)') is not null and to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null then
  perform cron.schedule('lawyeon-messenger-web-push','* * * * *','select lawyeon_messenger.push_tick()');
 end if;
end $$;
