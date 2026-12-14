-- Delegated messages retain both the visible Relo author and the authenticated submitter.
set local lock_timeout='4s';
alter table lawyeon_messenger.messages
  drop constraint messages_delegated_reply,
  add constraint messages_delegated_author check (delegated_by is null or (
    display_author='relo' and actor_id='626f7400-0000-4000-8000-000000000001'::uuid
    and delegated_by<>actor_id and request_id is not null));

create function lawyeon_messenger.post_delegated_relo_message(
  p_channel uuid,p_parent uuid,p_body text,p_request_id uuid,p_attachment_only boolean,p_names text[],p_bytes bytea[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  prior lawyeon_messenger.messages%rowtype;
  message_id uuid;
begin
  if not lawyeon_messenger.can_reply_as_relo(p_channel) then
    raise exception using errcode='42501',message='Delegated posting is unavailable';
  end if;
  if p_request_id is null or p_body is null or p_body !~ '[^[:space:]]' or char_length(p_body)>12000
     or p_attachment_only is null or p_names is null or p_bytes is null or cardinality(p_names)<>cardinality(p_bytes)
     or cardinality(p_names)>4 or array_ndims(p_names)>1 or array_ndims(p_bytes)>1
     or (p_attachment_only and (cardinality(p_names)=0 or p_body<>'첨부파일')) then
    raise exception using errcode='22023',message='Invalid message';
  end if;
  if exists(select 1 from unnest(p_names) n where n is null or length(btrim(n)) not between 1 and 240
        or n in ('.','..') or n ~ '[[:cntrl:]/]' or strpos(n,chr(92))>0)
     or exists(select 1 from unnest(p_bytes) b where b is null or octet_length(b)=0)
     or (select coalesce(sum(octet_length(b)),0) from unnest(p_bytes) b)>10485760 then
    raise exception using errcode='22023',message='Invalid attachment';
  end if;

  -- Use the same request locks as both the human and the trusted cloud posting paths.
  perform pg_advisory_xact_lock(hashtextextended(me::text || ':' || p_request_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended(bot::text || p_request_id::text,1483));
  -- History and attachment triggers update the room, so take the update-compatible lock up front.
  perform 1 from lawyeon_messenger.channels where id=p_channel for no key update;
  perform 1 from lawyeon_messenger.staff where id in (me,bot) order by id for share;
  perform 1 from lawyeon_messenger.channel_members where channel_id=p_channel and staff_id in (me,bot) order by staff_id for share;
  if not lawyeon_messenger.can_reply_as_relo(p_channel) then
    raise exception using errcode='42501',message='Delegated posting is unavailable';
  end if;
  if p_parent is not null and not lawyeon_messenger.live_root(p_channel,p_parent) then
    raise exception using errcode='P0002',message='Thread unavailable';
  end if;
  if exists(select 1 from lawyeon_messenger.messages m where m.actor_id=me and m.request_id=p_request_id) then
    raise exception using errcode='23505',message='Request was used for a different message';
  end if;
  select m.* into prior from lawyeon_messenger.messages m where m.actor_id=bot and m.request_id=p_request_id;
  if found then
    if prior.delegated_by is distinct from me or prior.channel_id<>p_channel or prior.parent_id is distinct from p_parent
       or prior.body<>p_body or prior.attachment_only<>p_attachment_only
       or p_names is distinct from array(select f.name from lawyeon_messenger.message_files f where f.message_id=prior.id order by f.position)
       or array(select sha256(b) from unnest(p_bytes) b) is distinct from
          array(select f.checksum from lawyeon_messenger.message_files f where f.message_id=prior.id order by f.position) then
      raise exception using errcode='23505',message='Request was used for a different message';
    end if;
    return jsonb_build_object('id',prior.id,'replayed',true);
  end if;
  insert into lawyeon_messenger.messages(channel_id,parent_id,actor_id,display_author,body,request_id,attachment_only,delegated_by)
    values(p_channel,p_parent,bot,'relo',p_body,p_request_id,p_attachment_only,me) returning id into message_id;
  insert into lawyeon_messenger.message_files(channel_id,message_id,position,name,bytes)
    select p_channel,message_id,f.pos-1,f.name,f.bytes from unnest(p_names,p_bytes) with ordinality as f(name,bytes,pos);
  return jsonb_build_object('id',message_id,'replayed',false);
end;
$$;

revoke all on function lawyeon_messenger.post_delegated_relo_message(uuid,uuid,text,uuid,boolean,text[],bytea[])
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.post_delegated_relo_message(uuid,uuid,text,uuid,boolean,text[],bytea[])
  to lawyeon_messenger_runtime;

-- Existing callers of the reply RPC still have to provide a thread root.
create or replace function lawyeon_messenger.post_delegated_relo_reply(
  p_channel uuid,p_parent uuid,p_body text,p_request_id uuid,p_attachment_only boolean,p_names text[],p_bytes bytea[]
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_parent is null then
    if not lawyeon_messenger.can_reply_as_relo(p_channel) then
      raise exception using errcode='42501',message='Delegated replies are unavailable';
    end if;
    raise exception using errcode='22023',message='Invalid reply';
  end if;
  return lawyeon_messenger.post_delegated_relo_message(p_channel,p_parent,p_body,p_request_id,p_attachment_only,p_names,p_bytes);
end;
$$;

-- A trusted service retry cannot claim a request submitted by a person.
create or replace function lawyeon_messenger.post_relo(
  p_channel uuid,p_body text,p_parent uuid default null,p_request_id uuid default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_bot constant uuid := '626f7400-0000-4000-8000-000000000001';
  v_previous lawyeon_messenger.messages%rowtype;
  v_id uuid;
begin
  if not exists(select 1 from lawyeon_messenger.channel_members m
    join lawyeon_messenger.staff s on s.id=m.staff_id
    join lawyeon_messenger.channels c on c.id=m.channel_id
    where c.id=p_channel and c.kind in ('case','announcement') and s.id=v_bot and s.enabled and m.can_post) then
    raise exception 'Relo가 참여하는 사건 또는 공지 채널을 선택해 주세요.' using errcode='42501';
  end if;
  if p_body is null or p_body !~ '[^[:space:]]' or char_length(p_body)>12000 then
    raise exception '메시지는 1~12,000자로 입력해 주세요.' using errcode='22023';
  end if;
  if p_parent is not null and not exists(select 1 from lawyeon_messenger.messages m
    where m.id=p_parent and m.channel_id=p_channel and m.parent_id is null) then
    raise exception '이 채널의 원문 메시지를 선택해 주세요.' using errcode='22023';
  end if;
  if p_request_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_bot::text || p_request_id::text,1483));
    select * into v_previous from lawyeon_messenger.messages m where m.actor_id=v_bot and m.request_id=p_request_id;
    if found then
      if v_previous.delegated_by is not null or v_previous.channel_id<>p_channel or v_previous.body<>p_body or v_previous.parent_id is distinct from p_parent then
        raise exception '이미 사용된 요청 번호입니다.' using errcode='22023';
      end if;
      return v_previous.id;
    end if;
  end if;
  insert into lawyeon_messenger.messages(channel_id,actor_id,display_author,body,parent_id,request_id)
    values(p_channel,v_bot,'relo',p_body,p_parent,p_request_id) returning id into v_id;
  return v_id;
end;
$$;
