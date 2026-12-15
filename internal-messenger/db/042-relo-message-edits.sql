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

create function lawyeon_messenger.edit_workspace_message(
  p_channel uuid,p_message uuid,p_body text,p_revision integer
) returns void language plpgsql security definer set search_path='' as $$
declare
  me uuid:=lawyeon_messenger.actor();
  bot constant uuid:='626f7400-0000-4000-8000-000000000001';
  item lawyeon_messenger.messages%rowtype;
  new_body text:=btrim(p_body);
begin
  if me is null or not lawyeon_messenger.is_member(p_channel,true) then
    raise exception using errcode='42501',message='Channel access required';
  end if;
  -- Older Relo messages have the human submitter in actor_id; display_author is authoritative.
  if not exists(select from lawyeon_messenger.messages
    where channel_id=p_channel and id=p_message and display_author='relo') then
    perform lawyeon_messenger.change_message(p_channel,p_message,'edit',p_body,p_revision,null);
    return;
  end if;
  if not lawyeon_messenger.can_edit_relo(p_channel) then
    raise exception using errcode='42501',message='Relo editing is unavailable';
  end if;
  -- Order matches delegated posting. Serialize with a hold, archive, or either posting grant changing.
  perform 1 from lawyeon_messenger.channels where id=p_channel for no key update;
  perform 1 from lawyeon_messenger.staff where id in (me,bot) order by id for share;
  perform 1 from lawyeon_messenger.channel_members where channel_id=p_channel and staff_id in (me,bot) order by staff_id for share;
  if not lawyeon_messenger.can_edit_relo(p_channel) then
    raise exception using errcode='42501',message='Relo editing is unavailable';
  end if;
  select * into item from lawyeon_messenger.messages
    where channel_id=p_channel and id=p_message and display_author='relo' for update;
  if not found or item.deleted_at is not null
    or (item.parent_id is not null and not lawyeon_messenger.live_root(p_channel,item.parent_id)) then
    raise exception using errcode='P0002',message='Message unavailable';
  end if;
  if p_revision is distinct from item.revision then
    raise exception using errcode='23505',message='Message changed since it was opened';
  end if;
  if new_body is null or char_length(new_body)>12000 or
    (new_body='' and not exists(select from lawyeon_messenger.message_files where message_id=p_message)) then
    raise exception using errcode='22023',message='A message body or file is required';
  end if;
  update lawyeon_messenger.messages
    set body=case when new_body='' then '첨부파일' else new_body end,attachment_only=(new_body=''),
      edited_at=clock_timestamp(),revision=revision+1
    where channel_id=p_channel and id=p_message;
  perform lawyeon_messenger.record_governance_event('relo_message_edited',p_channel,p_message);
end;
$$;
revoke all on function lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer)
  from public,anon,authenticated,service_role,lawyeon_messenger_edge,lawyeon_messenger_runtime;
grant execute on function lawyeon_messenger.edit_workspace_message(uuid,uuid,text,integer) to lawyeon_messenger_runtime;
