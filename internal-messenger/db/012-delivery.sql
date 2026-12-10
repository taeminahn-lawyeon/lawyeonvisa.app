-- Staff-owned scheduled messages and private reminders. Only the database worker publishes due messages.
create table lawyeon_messenger.delivery_queue (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('schedule','reminder')),
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  message_id uuid,
  body text not null check (char_length(body)<=12000),
  due_at timestamptz not null,
  state text not null default 'pending' check (state in ('pending','unavailable')),
  revision integer not null default 1,
  unique(staff_id,request_id),
  foreign key(channel_id,message_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
create index delivery_jobs_due on lawyeon_messenger.delivery_queue(due_at,id) where kind='schedule' and state='pending';
create index delivery_personal_list on lawyeon_messenger.delivery_queue(staff_id,due_at,id);
create table lawyeon_messenger.delivery_files (
  job_id uuid not null references lawyeon_messenger.delivery_queue(id) on delete cascade,
  position smallint not null check(position between 0 and 3),
  name text not null, bytes bytea not null check(octet_length(bytes) between 1 and 10485760),
  primary key(job_id,position)
);
create table lawyeon_messenger.delivery_preferences (
  staff_id uuid primary key references lawyeon_messenger.staff(id) on delete cascade,
  desktop boolean not null default false, dnd_until timestamptz
);
create table lawyeon_messenger.channel_alerts (
  channel_id uuid references lawyeon_messenger.channels(id) on delete cascade,
  staff_id uuid references lawyeon_messenger.staff(id) on delete cascade,
  mode text not null check(mode in ('all','mentions','mute')),
  primary key(staff_id,channel_id)
);
alter table lawyeon_messenger.delivery_queue enable row level security;
alter table lawyeon_messenger.delivery_files enable row level security;
alter table lawyeon_messenger.delivery_preferences enable row level security;
alter table lawyeon_messenger.channel_alerts enable row level security;
revoke all on lawyeon_messenger.delivery_queue,lawyeon_messenger.delivery_files,
  lawyeon_messenger.delivery_preferences,lawyeon_messenger.channel_alerts
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant select on lawyeon_messenger.delivery_queue,lawyeon_messenger.delivery_preferences,
  lawyeon_messenger.channel_alerts to lawyeon_messenger_runtime;
grant select(job_id,position,name) on lawyeon_messenger.delivery_files to lawyeon_messenger_runtime;
create policy delivery_owner on lawyeon_messenger.delivery_queue for select to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false));
create policy delivery_file_owner on lawyeon_messenger.delivery_files for select to lawyeon_messenger_runtime
  using(exists(select 1 from lawyeon_messenger.delivery_queue q where q.id=job_id));
create policy delivery_preference_owner on lawyeon_messenger.delivery_preferences for select to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()));
create policy delivery_channel_owner on lawyeon_messenger.channel_alerts for select to lawyeon_messenger_runtime
  using(staff_id=(select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false));

create function lawyeon_messenger.plan_delivery(p_key uuid,p_kind text,p_channel uuid,p_message uuid,
  p_body text,p_due timestamptz,p_files jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor(); job uuid; previous lawyeon_messenger.delivery_queue%rowtype;
  f jsonb; filename text; content bytea; total integer:=0; pos integer:=0;
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,p_kind='schedule') then
    raise exception using errcode='42501',message='Conversation unavailable'; end if;
  if p_kind is null or p_kind not in ('schedule','reminder') or p_key is null or p_due is null or not isfinite(p_due)
     or p_body is null or char_length(p_body)>12000 or jsonb_typeof(p_files) is distinct from 'array' then
    raise exception using errcode='22023',message='Invalid delivery'; end if;
  if jsonb_array_length(p_files)>4 or (p_kind='reminder' and jsonb_array_length(p_files)>0)
     or (btrim(p_body)='' and jsonb_array_length(p_files)=0 and not(p_kind='reminder' and p_message is not null)) then
    raise exception using errcode='22023',message='Empty or invalid delivery'; end if;
  if p_message is not null and not exists(select 1 from lawyeon_messenger.messages m
    where m.channel_id=p_channel and m.id=p_message and m.deleted_at is null and (p_kind='reminder' or m.parent_id is null)) then
    raise exception using errcode='P0002',message='Message unavailable'; end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text||':'||p_key::text,1230));
  select * into previous from lawyeon_messenger.delivery_queue where staff_id=me and request_id=p_key;
  if previous.id is null then
    if p_due<=clock_timestamp() then raise exception using errcode='22023',message='Choose a future time'; end if;
    insert into lawyeon_messenger.delivery_queue(staff_id,request_id,kind,channel_id,message_id,body,due_at)
      values(me,p_key,p_kind,p_channel,p_message,p_body,p_due) returning id into job;
  else
    if (previous.kind,previous.channel_id,previous.message_id,previous.body,previous.due_at)
       is distinct from (p_kind,p_channel,p_message,p_body,p_due) then
      raise exception using errcode='23505',message='Different delivery for the same request'; end if;
    job:=previous.id;
  end if;
  for f in select value from jsonb_array_elements(p_files) loop
    filename:=f->>'name';
    if filename is null or char_length(btrim(filename)) not between 1 and 240 or filename in ('.','..')
       or strpos(filename,'/')>0 or strpos(filename,chr(92))>0 or filename ~ '[[:cntrl:]]'
       or jsonb_typeof(f->'data') is distinct from 'string' or length(f->>'data')>4*((10485760-total+2)/3) then
      raise exception using errcode='22023',message='Invalid file'; end if;
    content:=decode(f->>'data','base64'); total:=total+octet_length(content);
    if octet_length(content)=0 or total>10485760 then raise exception using errcode='22023',message='Invalid file size'; end if;
    if previous.id is null then
      insert into lawyeon_messenger.delivery_files(job_id,position,name,bytes) values(job,pos,filename,content);
    elsif not exists(select 1 from lawyeon_messenger.delivery_files t where t.job_id=job and t.position=pos and t.name=filename and t.bytes=content) then
      raise exception using errcode='23505',message='Different file for the same request'; end if;
    pos:=pos+1;
  end loop;
  if previous.id is not null and (select count(*) from lawyeon_messenger.delivery_files where job_id=job)<>pos then
    raise exception using errcode='23505',message='Different files for the same request'; end if;
  return job;
end;
$$;

create function lawyeon_messenger.change_delivery(p_id uuid,p_revision integer,p_action text,p_due timestamptz,p_body text)
returns void language plpgsql security definer set search_path='' as $$
declare job lawyeon_messenger.delivery_queue%rowtype;
begin
  select * into job from lawyeon_messenger.delivery_queue where id=p_id and staff_id=lawyeon_messenger.actor() for update;
  if job.id is null or not lawyeon_messenger.is_member(job.channel_id,false) then
    raise exception using errcode='P0002',message='Delivery unavailable'; end if;
  if p_revision is distinct from job.revision then raise exception using errcode='23505',message='Delivery changed'; end if;
  if p_action='cancel' then delete from lawyeon_messenger.delivery_queue where id=job.id; return; end if;
  if p_action is distinct from 'reschedule' or p_due is null or not isfinite(p_due) or p_due<=clock_timestamp()
    or char_length(p_body)>12000 then raise exception using errcode='22023',message='Invalid delivery update'; end if;
  if job.kind='schedule' and not lawyeon_messenger.is_member(job.channel_id,true) then
    raise exception using errcode='42501',message='Cannot post here'; end if;
  if p_body is not null and btrim(p_body)='' and not (job.kind='reminder' and job.message_id is not null)
    and not exists(select 1 from lawyeon_messenger.delivery_files where job_id=job.id) then
    raise exception using errcode='22023',message='Empty message'; end if;
  update lawyeon_messenger.delivery_queue set due_at=p_due,body=coalesce(p_body,body),state='pending',revision=revision+1 where id=job.id;
end;
$$;

create function lawyeon_messenger.delivery_settings(p_channel uuid,p_mode text,p_until timestamptz,p_desktop boolean)
returns void language plpgsql security definer set search_path='' as $$
declare me uuid:=lawyeon_messenger.actor();
begin
  if me is null then raise exception using errcode='42501',message='Sign-in required'; end if;
  if p_channel is not null then
    if not lawyeon_messenger.is_member(p_channel,false) then raise exception using errcode='42501',message='Conversation unavailable'; end if;
    if p_mode='default' then delete from lawyeon_messenger.channel_alerts where staff_id=me and channel_id=p_channel;
    elsif p_mode in ('all','mentions','mute') then
      insert into lawyeon_messenger.channel_alerts values(p_channel,me,p_mode)
        on conflict(staff_id,channel_id) do update set mode=excluded.mode;
    else raise exception using errcode='22023',message='Invalid alert mode'; end if;
  elsif p_mode='dnd' then
    if p_until is not null and not isfinite(p_until) then raise exception using errcode='22023',message='Invalid DND time'; end if;
    insert into lawyeon_messenger.delivery_preferences(staff_id,dnd_until) values(me,p_until)
      on conflict(staff_id) do update set dnd_until=excluded.dnd_until;
  elsif p_mode='desktop' and p_desktop is not null then
    insert into lawyeon_messenger.delivery_preferences(staff_id,desktop) values(me,p_desktop)
      on conflict(staff_id) do update set desktop=excluded.desktop;
  else raise exception using errcode='22023',message='Invalid alert setting'; end if;
end;
$$;

create function lawyeon_messenger.deliver_due_messages() returns integer
language plpgsql security definer set search_path='' as $$
declare job lawyeon_messenger.delivery_queue%rowtype; sent uuid; delivered integer:=0;
  bound_subject text; bound_email text;
  prior_subject text:=coalesce(current_setting('lawyeon_messenger.google_subject',true),'');
  prior_email text:=coalesce(current_setting('lawyeon_messenger.google_email',true),'');
begin
  if not pg_try_advisory_xact_lock(27412,1) then return 0;end if;
  for job in select q.* from lawyeon_messenger.delivery_queue q where q.kind='schedule'
     and q.state='pending' and q.due_at<=clock_timestamp() order by q.due_at,q.id limit 120 for update skip locked loop
    select s.google_subject,s.email into bound_subject,bound_email
      from lawyeon_messenger.staff s join lawyeon_messenger.channel_members cm on cm.staff_id=s.id
      join lawyeon_messenger.channels c on c.id=cm.channel_id
      where s.id=job.staff_id and s.enabled and nullif(s.google_subject,'') is not null
        and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid
        and cm.channel_id=job.channel_id and cm.can_post and (to_jsonb(c)->>'archived_at') is null
      for share of s,cm for no key update of c;
    if not found then
      update lawyeon_messenger.delivery_queue set state='unavailable',revision=revision+1 where id=job.id; continue;
    end if;
    if job.message_id is not null then
      perform 1 from lawyeon_messenger.messages m where m.channel_id=job.channel_id and m.id=job.message_id
        and m.parent_id is null and m.deleted_at is null for share;
      if not found then
        update lawyeon_messenger.delivery_queue set state='unavailable',revision=revision+1 where id=job.id; continue;
      end if;
    end if;
    begin
      perform set_config('lawyeon_messenger.google_subject',bound_subject,true);
      perform set_config('lawyeon_messenger.google_email',bound_email,true);
      if lawyeon_messenger.actor() is distinct from job.staff_id or not lawyeon_messenger.is_member(job.channel_id,true) then
        raise exception using errcode='42501',message='Current posting authority required';end if;
      insert into lawyeon_messenger.messages(channel_id,parent_id,actor_id,display_author,body,request_id,attachment_only)
        values(job.channel_id,job.message_id,job.staff_id,'staff',coalesce(nullif(btrim(job.body),''),'첨부파일'),job.id,btrim(job.body)='')
        returning id into sent;
      insert into lawyeon_messenger.message_files(channel_id,message_id,position,name,bytes)
        select job.channel_id,sent,f.position,f.name,f.bytes from lawyeon_messenger.delivery_files f where f.job_id=job.id;
      perform set_config('lawyeon_messenger.google_subject',prior_subject,true);
      perform set_config('lawyeon_messenger.google_email',prior_email,true);
    exception when insufficient_privilege or foreign_key_violation or check_violation then
      -- The exception block rolls back the scoped actor and any partial message/file/trigger writes.
      update lawyeon_messenger.delivery_queue set state='unavailable',revision=revision+1 where id=job.id;continue;
    end;
    delete from lawyeon_messenger.delivery_queue where id=job.id;
    delivered:=delivered+1;
  end loop;
  return delivered;
end;
$$;
create function lawyeon_messenger.delivery_worker_active() returns boolean
language plpgsql stable security definer set search_path='' as $$
declare active boolean;
begin
  if to_regclass('cron.job') is null then return false; end if;
  execute 'select exists(select 1 from cron.job where jobname=$1 and database=current_database() and active)' into active using 'lawyeon-messenger-scheduled-delivery';
  return active;
end;
$$;
revoke all on function lawyeon_messenger.deliver_due_messages(),lawyeon_messenger.delivery_worker_active(),
  lawyeon_messenger.plan_delivery(uuid,text,uuid,uuid,text,timestamptz,jsonb),
  lawyeon_messenger.change_delivery(uuid,integer,text,timestamptz,text),
  lawyeon_messenger.delivery_settings(uuid,text,timestamptz,boolean)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.delivery_worker_active(),lawyeon_messenger.plan_delivery(uuid,text,uuid,uuid,text,timestamptz,jsonb),
  lawyeon_messenger.change_delivery(uuid,integer,text,timestamptz,text),
  lawyeon_messenger.delivery_settings(uuid,text,timestamptz,boolean) to lawyeon_messenger_runtime;
-- Vanilla PostgreSQL CI runs the same worker directly on its disposable cluster.
do $$ begin
  if exists(select 1 from pg_available_extensions where name='pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('lawyeon-messenger-scheduled-delivery','* * * * *','select lawyeon_messenger.deliver_due_messages()');
  end if;
end $$;
