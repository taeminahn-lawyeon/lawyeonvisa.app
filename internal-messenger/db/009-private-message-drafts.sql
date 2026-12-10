-- Each author has one plain-text draft per channel composer or root thread.
-- An empty row is a versioned tombstone. Only PostgreSQL assigns versions and times.
create table lawyeon_messenger.message_drafts (
  staff_id uuid not null references lawyeon_messenger.staff(id) on delete cascade,
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  parent_id uuid,
  body text not null check (char_length(body) <= 12000),
  version bigint not null default 1 check (version > 0),
  updated_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (staff_id, channel_id, parent_id),
  foreign key (channel_id, parent_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
create index message_drafts_active_owner_idx
  on lawyeon_messenger.message_drafts(staff_id,updated_at desc) where body <> '';
alter table lawyeon_messenger.message_drafts enable row level security;
revoke all on lawyeon_messenger.message_drafts
  from public, anon, authenticated, service_role, lawyeon_messenger_edge, lawyeon_messenger_runtime;
grant select on lawyeon_messenger.message_drafts to lawyeon_messenger_runtime;
create policy select_own_visible_draft on lawyeon_messenger.message_drafts for select
  to lawyeon_messenger_runtime using (
    staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id,false)
  );

-- The public-facing entry points below call this with the verified request actor.
create function lawyeon_messenger.draft_actor(p_channel uuid,p_parent uuid,p_post boolean)
returns uuid language plpgsql stable security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,p_post) or
     (p_parent is not null and not exists (
       select 1 from lawyeon_messenger.messages m where m.channel_id=p_channel and m.id=p_parent and m.parent_id is null
     )) then
    raise exception using errcode='P0002', message='Conversation unavailable';
  end if;
  return me;
end;
$$;
revoke all on function lawyeon_messenger.draft_actor(uuid,uuid,boolean)
  from public, anon, authenticated, service_role, lawyeon_messenger_edge, lawyeon_messenger_runtime;

create function lawyeon_messenger.get_draft(p_channel uuid,p_parent uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.draft_actor(p_channel,p_parent,false);
  item lawyeon_messenger.message_drafts%rowtype;
begin
  select * into item from lawyeon_messenger.message_drafts
  where staff_id=me and channel_id=p_channel and parent_id is not distinct from p_parent;
  return jsonb_build_object('body',coalesce(item.body,''),'version',coalesce(item.version,0),'updated_at',item.updated_at);
end;
$$;

create function lawyeon_messenger.save_draft(p_channel uuid,p_parent uuid,p_body text,p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.draft_actor(p_channel,p_parent,p_body is distinct from '');
  item lawyeon_messenger.message_drafts%rowtype;
  conflict boolean := false;
begin
  if p_body is null or char_length(p_body)>12000 or p_expected_version is null or p_expected_version<0 then
    raise exception using errcode='22023', message='Invalid draft or version';
  end if;
  if p_expected_version=0 then
    insert into lawyeon_messenger.message_drafts(staff_id,channel_id,parent_id,body)
    values(me,p_channel,p_parent,p_body) on conflict do nothing returning * into item;
  end if;
  if item.version is null then
    -- The unique key serializes concurrent first writes. The row lock serializes subsequent revisions.
    select * into item from lawyeon_messenger.message_drafts
    where staff_id=me and channel_id=p_channel and parent_id is not distinct from p_parent for update;
    if not found then
      conflict := true;
    elsif item.body is distinct from p_body then
      if item.version <> p_expected_version then
        conflict := true;
      else
        update lawyeon_messenger.message_drafts set body=p_body,version=version+1,updated_at=clock_timestamp()
        where staff_id=me and channel_id=p_channel and parent_id is not distinct from p_parent
        returning * into item;
      end if;
    end if;
  end if;
  return jsonb_build_object('body',coalesce(item.body,''),'version',coalesce(item.version,0),
                            'updated_at',item.updated_at,'conflict',conflict);
end;
$$;

create function lawyeon_messenger.list_drafts()
returns table(channel_id uuid,parent_id uuid,body text,version bigint,updated_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select d.channel_id,d.parent_id,d.body,d.version,d.updated_at
  from lawyeon_messenger.message_drafts d
  where d.staff_id=(select lawyeon_messenger.actor()) and d.body<>''
    and lawyeon_messenger.is_member(d.channel_id,false)
  order by d.updated_at desc,d.channel_id,d.parent_id nulls first;
$$;
revoke all on function lawyeon_messenger.get_draft(uuid,uuid),
  lawyeon_messenger.save_draft(uuid,uuid,text,bigint),lawyeon_messenger.list_drafts()
  from public, anon, authenticated, service_role, lawyeon_messenger_edge, lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.get_draft(uuid,uuid),
  lawyeon_messenger.save_draft(uuid,uuid,text,bigint),lawyeon_messenger.list_drafts()
  to lawyeon_messenger_runtime;
