-- Group direct rooms retain the existing direct-message membership, search and posting policies.
alter table lawyeon_messenger.channels add column is_group_dm boolean not null default false
  check (not is_group_dm or kind='direct');

create function lawyeon_messenger.open_direct_conversation(p_recipients uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  participants uuid[];
  room uuid;
begin
  if me is null then raise exception 'Staff required' using errcode='42501'; end if;
  if coalesce(cardinality(p_recipients),0) not between 1 and 8 then
    raise exception 'Choose one to eight recipients' using errcode='22023';
  end if;
  select array_agg(distinct p order by p) into participants from unnest(array_append(p_recipients,me)) p;
  if cardinality(participants) <> cardinality(p_recipients)+1 or exists (
    select 1 from unnest(participants) p where not exists (
      select 1 from lawyeon_messenger.staff s where s.id=p and s.enabled
        and s.id<>'626f7400-0000-4000-8000-000000000001'::uuid
    )
  ) then raise exception 'Invalid recipients' using errcode='22023'; end if;
  if cardinality(participants)=2 then
    return lawyeon_messenger.open_channel('direct',null,p_recipients);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(array_to_string(participants,','),1301));
  select c.id into room from lawyeon_messenger.channels c
    join lawyeon_messenger.channel_members cm on cm.channel_id=c.id
    where c.is_group_dm and exists(select 1 from lawyeon_messenger.channel_members m where m.channel_id=c.id and m.staff_id=me)
    group by c.id having array_agg(cm.staff_id order by cm.staff_id)=participants
    order by c.id limit 1;
  if found then return room; end if;
  insert into lawyeon_messenger.channels(kind,name,created_by,is_group_dm)
    values('direct','그룹 메시지',me,true) returning id into room;
  insert into lawyeon_messenger.channel_members(channel_id,staff_id) select room,p from unnest(participants) p;
  return room;
end;
$$;

-- Only the destination message is published. Each viewer's preview is resolved against the source room at read time.
create table lawyeon_messenger.message_forwards (
  message_id uuid primary key references lawyeon_messenger.messages(id) on delete cascade,
  source_id uuid references lawyeon_messenger.messages(id) on delete set null,
  comment_checksum bytea not null
);
create index message_forwards_source_idx on lawyeon_messenger.message_forwards(source_id) where source_id is not null;
alter table lawyeon_messenger.message_forwards enable row level security;
revoke all on lawyeon_messenger.message_forwards from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;

create function lawyeon_messenger.forward_message(p_source_channel uuid,p_source uuid,p_destination uuid,p_comment text,p_request uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  posted uuid;
  previous lawyeon_messenger.messages%rowtype;
  source uuid;
  fingerprint bytea;
  comment_hash bytea;
begin
  if me is null then raise exception 'Staff required' using errcode='42501'; end if;
  if p_request is null or p_comment is null or char_length(p_comment)>12000 then
    raise exception 'Invalid forward' using errcode='22023';
  end if;
  if not lawyeon_messenger.is_member(p_destination,false) or not lawyeon_messenger.is_member(p_source_channel,false) then
    raise exception 'Conversation unavailable' using errcode='P0002';
  end if;
  if not lawyeon_messenger.is_member(p_destination,true) then raise exception 'Read-only conversation' using errcode='42501'; end if;
  perform 1 from lawyeon_messenger.messages m where m.channel_id=p_source_channel and m.id=p_source and m.deleted_at is null for share;
  if not found then raise exception 'Message unavailable' using errcode='P0002'; end if;
  comment_hash := sha256(convert_to(p_comment,'UTF8'));
  -- Normal sends and forwards share the same actor/request UUID namespace and transaction lock.
  perform pg_advisory_xact_lock(hashtextextended(me::text||':'||p_request::text,0));
  select * into previous from lawyeon_messenger.messages m where m.actor_id=me and m.request_id=p_request;
  if found then
    select f.source_id,f.comment_checksum into source,fingerprint from lawyeon_messenger.message_forwards f where f.message_id=previous.id;
    if not found or previous.channel_id<>p_destination or source is distinct from p_source or fingerprint<>comment_hash then
      raise exception 'Request ID already used' using errcode='23505';
    end if;
    return previous.id;
  end if;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body,request_id)
    values(p_destination,me,'staff',coalesce(nullif(btrim(p_comment),''),'전달한 메시지'),p_request) returning id into posted;
  insert into lawyeon_messenger.message_forwards(message_id,source_id,comment_checksum) values(posted,p_source,comment_hash);
  return posted;
end;
$$;

create function lawyeon_messenger.forward_previews(p_messages uuid[])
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
  left join lawyeon_messenger.messages src on src.id=f.source_id and src.deleted_at is null
    and lawyeon_messenger.is_member(src.channel_id,false)
  where f.message_id=any(p_messages) and cardinality(p_messages)<=201 and lawyeon_messenger.is_member(dst.channel_id,false);
$$;

revoke all on function lawyeon_messenger.open_direct_conversation(uuid[]),
  lawyeon_messenger.forward_message(uuid,uuid,uuid,text,uuid),lawyeon_messenger.forward_previews(uuid[])
  from public,anon,authenticated,service_role,lawyeon_messenger_edge;
grant execute on function lawyeon_messenger.open_direct_conversation(uuid[]),
  lawyeon_messenger.forward_message(uuid,uuid,uuid,text,uuid),lawyeon_messenger.forward_previews(uuid[])
  to lawyeon_messenger_runtime;
