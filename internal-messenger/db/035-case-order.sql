-- Client rooms stay attached to the matter root. Only their position within a
-- phase changes. A null position keeps the original alphabetical order.
alter table lawyeon_messenger.channels add column case_order integer
  check (case_order is null or (sidebar_group='case' and case_order>0 and archived_at is null));

-- Match the Korean numeric sort used in the sidebar when seeding the first order.
do $collation$
begin
  if exists(select 1 from pg_catalog.pg_collation where collprovider='i') then
    create collation lawyeon_messenger.case_label_order (provider=icu, locale='ko-u-kn-true', deterministic=false);
  else
    create collation lawyeon_messenger.case_label_order from pg_catalog."C";
  end if;
end;
$collation$;

create function lawyeon_messenger.protect_case_order() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.case_order is null then return new; end if;
  elsif new.case_phase is distinct from old.case_phase or new.archived_at is distinct from old.archived_at then
    new.case_order:=null;
    return new;
  elsif new.case_order is not distinct from old.case_order then
    return new;
  end if;
  if not exists(select 1 from lawyeon_messenger.navigation_revision where editing_xid=pg_current_xact_id()) then
    raise exception using errcode='42501',message='Use the navigation controls';
  end if;
  return new;
end;
$$;
-- Run after sync_case_phase, including when an older client updates case_status.
create trigger validate_case_order before insert or update of case_order,case_phase,case_status,archived_at
  on lawyeon_messenger.channels for each row execute function lawyeon_messenger.protect_case_order();

create function lawyeon_messenger.move_case_channel(p_channel uuid,p_phase text,p_expected_phase text,p_before uuid,p_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  admin_id uuid:=lawyeon_messenger.actor();
  room lawyeon_messenger.channels%rowtype;
  revision bigint; previous uuid[]; siblings uuid[]; ordered uuid[]; insertion integer;
begin
  perform 1 from lawyeon_messenger.staff where id=admin_id and enabled and can_manage_staff
    and lawyeon_messenger.navigation_admin() for share;
  if not found then raise exception using errcode='42501',message='Workspace administrator required'; end if;
  if p_version is null or p_version<0 or p_channel is null or p_before=p_channel
    or p_phase is null or p_phase not in ('inquiry','active','closed')
    or p_expected_phase is null or p_expected_phase not in ('inquiry','active','closed') then
    raise exception using errcode='22023',message='Invalid matter position';
  end if;
  select version into strict revision from lawyeon_messenger.navigation_revision for update;
  perform pg_advisory_xact_lock(hashtextextended(p_channel::text,3028));
  -- Lock the same rows the operation will touch. A private room outside the
  -- administrator's roster must never be used as an anchor or renumbered.
  perform 1 from lawyeon_messenger.channels c join lawyeon_messenger.channel_members m
    on m.channel_id=c.id and m.staff_id=admin_id
    where c.id in (p_channel,p_before) or (c.case_phase=p_phase and c.archived_at is null)
    order by c.id for update of c for share of m;
  if not lawyeon_messenger.is_member(p_channel,false) or
    (p_before is not null and not lawyeon_messenger.is_member(p_before,false)) then
    raise exception using errcode='P0002',message='Conversation unavailable';
  end if;
  select * into strict room from lawyeon_messenger.channels where id=p_channel;
  if room.sidebar_group<>'case' then
    raise exception using errcode='22023',message='Choose a case channel';
  end if;
  if not lawyeon_messenger.is_member(p_channel,true) then
    raise exception using errcode='42501',message='A posting member is required';
  end if;
  if revision<>p_version or room.case_phase<>p_expected_phase then
    return jsonb_build_object('version',revision,'changed',false,'conflict',true);
  end if;
  select coalesce(array_agg(c.id order by c.case_order nulls last,c.name collate lawyeon_messenger.case_label_order,c.id),array[]::uuid[])
    into previous from lawyeon_messenger.channels c join lawyeon_messenger.channel_members m
      on m.channel_id=c.id and m.staff_id=admin_id
    where c.case_phase=p_phase and c.archived_at is null;
  siblings:=array_remove(previous,p_channel);
  if p_before is not null and not (p_before=any(siblings)) then
    raise exception using errcode='22023',message='The position must be in the chosen case phase';
  end if;
  insertion:=coalesce(array_position(siblings,p_before),cardinality(siblings)+1);
  ordered:=siblings[1:insertion-1] || array[p_channel] || siblings[insertion:cardinality(siblings)];
  if previous=ordered then
    return jsonb_build_object('id',p_channel,'version',revision,'changed',false,'conflict',false);
  end if;
  if room.case_phase<>p_phase then
    perform lawyeon_messenger.set_case_phase(p_channel,p_phase,p_expected_phase);
  end if;
  update lawyeon_messenger.navigation_revision set editing_xid=pg_current_xact_id();
  update lawyeon_messenger.channels c set case_order=r.position::integer
    from unnest(ordered) with ordinality as r(id,position)
    where c.id=r.id and c.case_order is distinct from r.position;
  update lawyeon_messenger.navigation_revision set version=version+1,editing_xid=null returning version into revision;
  return jsonb_build_object('id',p_channel,'version',revision,'changed',true,'conflict',false);
end;
$$;
revoke all on function lawyeon_messenger.protect_case_order(),
  lawyeon_messenger.move_case_channel(uuid,text,text,uuid,bigint)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.move_case_channel(uuid,text,text,uuid,bigint)
  to lawyeon_messenger_runtime;
