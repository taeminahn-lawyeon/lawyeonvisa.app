-- Transient participants and WebRTC negotiation messages. Media never passes through these tables.
create table lawyeon_messenger.huddle_peers (
  id uuid primary key,
  channel_id uuid not null,
  staff_id uuid not null unique,
  muted boolean not null default false,
  camera boolean not null default false,
  sharing boolean not null default false,
  seen_at timestamptz not null default clock_timestamp(),
  unique(channel_id,id),
  foreign key(channel_id,staff_id) references lawyeon_messenger.channel_members(channel_id,staff_id) on delete cascade
);
create index huddle_peer_room on lawyeon_messenger.huddle_peers (channel_id,seen_at);
create index huddle_peer_expiry on lawyeon_messenger.huddle_peers (seen_at);
create table lawyeon_messenger.huddle_signals (
  id uuid primary key,
  channel_id uuid not null,
  sender uuid not null,
  recipient uuid not null,
  description jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  check (sender <> recipient),
  foreign key(channel_id,sender) references lawyeon_messenger.huddle_peers(channel_id,id) on delete cascade,
  foreign key(channel_id,recipient) references lawyeon_messenger.huddle_peers(channel_id,id) on delete cascade
);
create index huddle_signal_delivery on lawyeon_messenger.huddle_signals (recipient,created_at);
alter table lawyeon_messenger.huddle_peers enable row level security;
alter table lawyeon_messenger.huddle_signals enable row level security;
revoke all on lawyeon_messenger.huddle_peers,lawyeon_messenger.huddle_signals from public,anon,authenticated,service_role,lawyeon_messenger_runtime,lawyeon_messenger_edge;

create function lawyeon_messenger.huddle_exchange(p_room uuid,p_action text,p_peer uuid,p_to uuid,p_signal uuid,
  p_description jsonb,p_ack uuid[],p_muted boolean,p_camera boolean,p_sharing boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  cutoff timestamptz := clock_timestamp() - interval '150 seconds';
  participants jsonb;
  incoming jsonb;
begin
  if me is null or not lawyeon_messenger.is_member(p_room,false) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  -- Removing an expired participant cascades all their pending offers and answers.
  delete from lawyeon_messenger.huddle_peers where seen_at < cutoff;
  if p_action='status' then
    return jsonb_build_object('count',(select count(*) from lawyeon_messenger.huddle_peers where channel_id=p_room));
  end if;
  if p_peer is null or p_action is null or p_action not in ('join','leave','poll','signal') then
    raise exception using errcode='22023',message='Invalid huddle action';
  end if;
  if p_action='leave' then
    delete from lawyeon_messenger.huddle_peers where channel_id=p_room and id=p_peer and staff_id=me;
    return '{"ok":true}'::jsonb;
  end if;
  if not lawyeon_messenger.is_member(p_room,true) then
    raise exception using errcode='42501',message='Posting permission required to join';
  end if;
  if p_action='join' then
    perform pg_advisory_xact_lock(hashtextextended(me::text,3014));
    if exists (select 1 from lawyeon_messenger.huddle_peers where staff_id=me and (id<>p_peer or channel_id<>p_room)) then
      raise exception using errcode='23505',message='Already joined in another tab';
    end if;
    insert into lawyeon_messenger.huddle_peers(id,channel_id,staff_id,muted,camera,sharing)
    values(p_peer,p_room,me,coalesce(p_muted,false),coalesce(p_camera,false),coalesce(p_sharing,false))
    on conflict(id) do nothing;
  end if;
  if not exists(select 1 from lawyeon_messenger.huddle_peers where channel_id=p_room and id=p_peer and staff_id=me) then
    raise exception using errcode='P0002',message='Huddle session unavailable';
  end if;
  if p_action='signal' then
    if p_to is null or p_to=p_peer or p_signal is null or p_description is null or jsonb_typeof(p_description)<>'object'
       or coalesce(p_description->>'type','') not in ('offer','answer')
       or jsonb_typeof(p_description->'sdp') is distinct from 'string'
       or left(p_description->>'sdp',3)<>'v=0' or octet_length(p_description::text)>64000 then
      raise exception using errcode='22023',message='Invalid negotiation message';
    end if;
    if not exists (select 1 from lawyeon_messenger.huddle_peers where channel_id=p_room and id=p_to) then
      raise exception using errcode='P0002',message='Huddle participant unavailable';
    end if;
    if (select count(*) from lawyeon_messenger.huddle_signals where sender=p_peer and recipient=p_to)>=12 then
      raise exception using errcode='22023',message='Pending negotiation limit reached';
    end if;
    insert into lawyeon_messenger.huddle_signals(id,channel_id,sender,recipient,description)
    values(p_signal,p_room,p_peer,p_to,jsonb_build_object('type',p_description->>'type','sdp',p_description->>'sdp'))
    on conflict(id) do nothing;
    return '{"ok":true}'::jsonb;
  end if;
  if cardinality(p_ack)>100 then raise exception using errcode='22023',message='Invalid acknowledgement count'; end if;
  update lawyeon_messenger.huddle_peers set seen_at=clock_timestamp(),muted=coalesce(p_muted,muted),
    camera=coalesce(p_camera,camera),sharing=coalesce(p_sharing,sharing)
    where channel_id=p_room and id=p_peer and staff_id=me;
  if p_ack is not null then
    delete from lawyeon_messenger.huddle_signals where recipient=p_peer and channel_id=p_room and id=any(p_ack);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',s.display_name,'muted',p.muted,
    'camera',p.camera,'sharing',p.sharing) order by p.id),'[]'::jsonb)
    into participants from lawyeon_messenger.huddle_peers p
    join lawyeon_messenger.staff s on s.id=p.staff_id where p.channel_id=p_room and s.enabled;
  select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'from',i.sender,'description',i.description)
    order by i.created_at,i.id),'[]'::jsonb) into incoming from (
      select id,sender,description,created_at from lawyeon_messenger.huddle_signals
      where recipient=p_peer and channel_id=p_room order by created_at,id limit 50) i;
  return jsonb_build_object('participants',participants,'signals',incoming);
end;
$$;
revoke all on function lawyeon_messenger.huddle_exchange(uuid,text,uuid,uuid,uuid,jsonb,uuid[],boolean,boolean,boolean)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.huddle_exchange(uuid,text,uuid,uuid,uuid,jsonb,uuid[],boolean,boolean,boolean)
  to lawyeon_messenger_runtime;
