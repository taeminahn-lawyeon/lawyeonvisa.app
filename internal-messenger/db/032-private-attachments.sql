-- Keep the message and its bytes atomic until the private object has been read
-- back and verified. IDs, search semantics, grants and existing RLS stay in place.
set local lock_timeout='4s';
alter table lawyeon_messenger.message_files
  alter column size drop expression,
  alter column checksum drop expression,
  alter column bytes drop not null,
  add column stored_at timestamptz,
  add column search_text text;
alter table lawyeon_messenger.message_files
  alter column size set not null,
  alter column checksum set not null,
  add constraint file_integrity check (
    size between 1 and 10485760 and octet_length(checksum)=32
    and (bytes is null) = (stored_at is not null)
    and (bytes is null or (size=octet_length(bytes) and checksum=sha256(bytes)))
  );

-- New bytes enter through the existing column-limited INSERT grant, including
-- delegated replies. Never accept a storage pointer, digest or search text from a user.
create function lawyeon_messenger.prepare_attachment() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.bytes is null or new.stored_at is not null then raise check_violation; end if;
  new.size:=octet_length(new.bytes);
  new.checksum:=sha256(new.bytes);
  new.search_text:=null;
  return new;
end $$;
create trigger prepare_attachment before insert on lawyeon_messenger.message_files
for each row execute function lawyeon_messenger.prepare_attachment();

-- Service-only bucket. Ordinary Supabase Auth and Data API roles never gain
-- access even if a broad permissive policy is added to another feature later.
create policy erp_objects_server_only on storage.objects as restrictive for all
  to anon,authenticated using (bucket_id <> 'erp-attachments') with check (bucket_id <> 'erp-attachments');
create policy erp_bucket_server_only on storage.buckets as restrictive for all
  to anon,authenticated using (id <> 'erp-attachments') with check (id <> 'erp-attachments');

-- No filename, content, client identity or long-lived secret goes into this queue.
create table lawyeon_messenger.attachment_jobs (
  file_id uuid primary key,
  removing boolean not null default false,
  due_at timestamptz not null default now(),
  attempts integer not null default 0,
  ticket_hash bytea unique,
  expires timestamptz,
  lease uuid
);
alter table lawyeon_messenger.attachment_jobs enable row level security;
revoke all on lawyeon_messenger.attachment_jobs from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
create index attachment_jobs_due on lawyeon_messenger.attachment_jobs(due_at);

create function lawyeon_messenger.queue_attachment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    insert into lawyeon_messenger.attachment_jobs(file_id) values(new.id);
  else
    -- Only a true row removal (e.g. a channel purge), never a soft delete.
    -- Invalidate any in-flight upload lease and allow it to drain before removal.
    insert into lawyeon_messenger.attachment_jobs(file_id,removing,due_at)
    values(old.id,true,clock_timestamp()+interval '5 minutes')
    on conflict(file_id) do update set removing=true,due_at=excluded.due_at,
      attempts=0,ticket_hash=null,expires=null,lease=null;
  end if;
  return null;
end $$;
create trigger queue_attachment after insert or delete on lawyeon_messenger.message_files
for each row execute function lawyeon_messenger.queue_attachment();
insert into lawyeon_messenger.attachment_jobs(file_id) select id from lawyeon_messenger.message_files;

-- Only the DB scheduler can mint a one-time ticket. If there is no work, there
-- are no HTTP requests. Back off repeated failures and skip protected matters.
create function lawyeon_messenger.attachment_tick(batch_size int default 6) returns bigint[]
language plpgsql security definer set search_path='' as $$
declare
  job record;
  token text;
  request_id bigint;
  requests bigint[]:='{}';
begin
  if batch_size is null or batch_size not between 1 and 12 then raise invalid_parameter_value; end if;
  for job in
    select j.file_id,j.attempts from lawyeon_messenger.attachment_jobs j
    where j.due_at<=clock_timestamp() and (j.expires is null or j.expires<=clock_timestamp())
      and (j.removing or exists(
        select 1 from lawyeon_messenger.message_files f join lawyeon_messenger.channels c on c.id=f.channel_id
        where f.id=j.file_id and f.bytes is not null and not c.matter_hold))
    order by j.due_at,j.file_id limit batch_size for update of j skip locked
  loop
    token:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
    update lawyeon_messenger.attachment_jobs set
      ticket_hash=sha256(convert_to(token,'UTF8')),expires=clock_timestamp()+interval '2 minutes',lease=null,
      attempts=job.attempts+1,due_at=clock_timestamp()+interval '2 minutes' * (1 << least(6,job.attempts))
      where file_id=job.file_id;
    select net.http_post(url:='https://gqistzsergddnpcvuzba.supabase.co/functions/v1/lawyeon-messenger/attachment-worker',
      body:=jsonb_build_object('ticket',token),timeout_milliseconds:=65000) into request_id;
    requests:=array_append(requests,request_id);
  end loop;
  return requests;
end $$;

create function lawyeon_messenger.take_attachment(token text)
returns table(file_id uuid,removing boolean,lease uuid,bytes bytea,size integer,checksum bytea)
language plpgsql security definer set search_path='' as $$
begin
  if token is null or token !~ '^[0-9a-f]{64}$' then return; end if;
  return query
    with claimed as (
      update lawyeon_messenger.attachment_jobs j set ticket_hash=null,lease=gen_random_uuid(),
        expires=clock_timestamp()+interval '2 minutes'
      where j.ticket_hash=sha256(convert_to(token,'UTF8')) and j.expires>clock_timestamp() and j.lease is null
      returning j.file_id,j.removing,j.lease
    )
    select t.file_id,t.removing,t.lease,f.bytes,f.size,f.checksum
    from claimed t left join lawyeon_messenger.message_files f on f.id=t.file_id
    where (t.removing and f.id is null) or (not t.removing and f.bytes is not null);
end $$;

create function lawyeon_messenger.finish_attachment(target uuid,claim uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare removing_file boolean;
begin
  select j.removing into removing_file from lawyeon_messenger.attachment_jobs j
    where j.file_id=target and j.lease=claim and j.expires>clock_timestamp() for update;
  if not found then return false; end if;
  if removing_file then
    if exists(select 1 from lawyeon_messenger.message_files where id=target)
      or exists(select 1 from storage.objects where bucket_id='erp-attachments' and name='v1/'||target::text)
      then return false; end if;
  else
    -- Original stays intact on any mismatch, hold, failed write or stale lease.
    update lawyeon_messenger.message_files f set
      search_text=lawyeon_messenger.search_attachment_text(f.name,f.bytes),bytes=null,stored_at=clock_timestamp()
    where f.id=target and f.bytes is not null and f.checksum=sha256(f.bytes)
      and exists(select 1 from storage.objects o join storage.buckets b on b.id=o.bucket_id
        where b.id='erp-attachments' and b.public=false and b.file_size_limit=10485760
          and o.name='v1/'||target::text and o.metadata->>'size'=f.size::text);
    if not found then return false; end if;
  end if;
  delete from lawyeon_messenger.attachment_jobs where file_id=target and lease=claim;
  return found;
end $$;

create function lawyeon_messenger.storage_usage() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select 1 from lawyeon_messenger.staff where id=lawyeon_messenger.actor()
      and enabled and can_manage_staff) then raise insufficient_privilege; end if;
  return (select jsonb_build_object(
    'erp_files',count(*),'erp_bytes',coalesce(sum(size),0),
    'stored_files',count(stored_at),'stored_bytes',coalesce(sum(size) filter(where stored_at is not null),0),
    'storage_bytes',(select coalesce(sum((metadata->>'size')::bigint),0) from storage.objects),
    'quota_bytes',100000000000)
    from lawyeon_messenger.message_files);
end $$;

revoke all on function lawyeon_messenger.prepare_attachment(),lawyeon_messenger.queue_attachment(),
  lawyeon_messenger.attachment_tick(integer),lawyeon_messenger.take_attachment(text),
  lawyeon_messenger.finish_attachment(uuid,uuid),lawyeon_messenger.storage_usage()
  from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;
-- The hosted Edge login is NOINHERIT. Worker calls do not assume the staff runtime role.
grant usage on schema lawyeon_messenger to lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.take_attachment(text),lawyeon_messenger.finish_attachment(uuid,uuid)
  to lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.storage_usage() to lawyeon_messenger_runtime;

-- Activate after deploying the worker and verifying a canary upload.
-- select cron.schedule('lawyeon-erp-attachments','* * * * *','select lawyeon_messenger.attachment_tick()');
