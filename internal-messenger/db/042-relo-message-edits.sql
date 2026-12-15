-- Delegated channel edits use the same operator and membership grants as posting.
-- A legal hold permits new messages but protects existing messages from edits.
create function lawyeon_messenger.can_edit_relo(p_channel uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select lawyeon_messenger.can_reply_as_relo(p_channel)
    and exists(select from lawyeon_messenger.channels where id=p_channel and not matter_hold);
$$;
revoke all on function lawyeon_messenger.can_edit_relo(uuid)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.can_edit_relo(uuid) to lawyeon_messenger_runtime;

create or replace function lawyeon_messenger.change_message(
  p_channel uuid, p_message uuid, p_action text, p_body text, p_revision integer, p_active boolean
) returns void language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  item lawyeon_messenger.messages%rowtype;
  new_body text;
  relo_edit boolean:=false;
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
begin
  if p_action is null or p_action not in ('edit','delete','pin','save') then
    raise exception using errcode='22023', message='Unknown message operation';
  end if;
  if me is null or not lawyeon_messenger.is_member(p_channel, p_action <> 'save') then
    raise exception using errcode='42501', message='Channel access required';
  end if;
  -- A Relo edit must serialize with an archive, a hold, and both posting grants.
  -- Use the channel/staff/membership lock order of the delegated posting RPC.
  if p_action='edit' and exists(select from lawyeon_messenger.messages
    where channel_id=p_channel and id=p_message and display_author='relo') then
    if not lawyeon_messenger.can_edit_relo(p_channel) then
      raise exception using errcode='42501',message='Relo editing is unavailable';
    end if;
    perform 1 from lawyeon_messenger.channels where id=p_channel for no key update;
    perform 1 from lawyeon_messenger.staff where id in (me,bot) order by id for share;
    perform 1 from lawyeon_messenger.channel_members where channel_id=p_channel and staff_id in (me,bot) order by staff_id for share;
    if not lawyeon_messenger.can_edit_relo(p_channel) then
      raise exception using errcode='42501',message='Relo editing is unavailable';
    end if;
    relo_edit:=true;
  end if;
  select * into item from lawyeon_messenger.messages where channel_id=p_channel and id=p_message for update;
  if not found then raise exception using errcode='P0002', message='Message unavailable'; end if;
  if p_action in ('edit','delete') then
    if not ((item.actor_id=me and item.display_author='staff') or (relo_edit and item.display_author='relo')) then
      raise exception using errcode='42501', message='Only the author may change a message';
    end if;
    if item.deleted_at is not null then
      if p_action='delete' then return; end if;
      raise exception using errcode='P0002', message='Message removed';
    end if;
    if relo_edit and item.parent_id is not null and not lawyeon_messenger.live_root(p_channel,item.parent_id) then
      raise exception using errcode='P0002',message='Thread unavailable';
    end if;
    if p_revision is distinct from item.revision then
      raise exception using errcode='23505', message='Message changed since it was opened';
    end if;
    if p_action='delete' then
      update lawyeon_messenger.messages
      set body='삭제한 메시지입니다.', attachment_only=false, deleted_at=clock_timestamp(), revision=revision+1
      where id=p_message;
      delete from lawyeon_messenger.message_pins where message_id=p_message;
      delete from lawyeon_messenger.message_saves where message_id=p_message;
      delete from lawyeon_messenger.reactions where message_id=p_message;
      return;
    end if;
    new_body := btrim(p_body);
    if new_body is null or char_length(new_body)>12000 or
        (new_body='' and not exists(select 1 from lawyeon_messenger.message_files where message_id=p_message)) then
      raise exception using errcode='22023', message='A message body or file is required';
    end if;
    update lawyeon_messenger.messages
    set body=case when new_body='' then '첨부파일' else new_body end, attachment_only=(new_body=''),
        edited_at=clock_timestamp(), revision=revision+1
    where id=p_message;
    if relo_edit then
      -- The event subject is the message UUID. Keep original authorship and body text out of the audit log.
      perform lawyeon_messenger.record_governance_event('relo_message_edited',p_channel,p_message);
    end if;
    return;
  end if;
  if item.deleted_at is not null then raise exception using errcode='P0002', message='Message removed'; end if;
  if p_active is null then raise exception using errcode='22023', message='Specify desired state'; end if;
  if p_action='pin' then
    if p_active then
      insert into lawyeon_messenger.message_pins(channel_id,message_id) values(p_channel,p_message)
      on conflict(message_id) do nothing;
    else delete from lawyeon_messenger.message_pins where message_id=p_message; end if;
  else
    if p_active then
      insert into lawyeon_messenger.message_saves(channel_id,message_id,staff_id) values(p_channel,p_message,me)
      on conflict(staff_id,message_id) do nothing;
    else delete from lawyeon_messenger.message_saves where staff_id=me and message_id=p_message; end if;
  end if;
end;
$$;
