-- Requires 006's message_files table and messages.attachment_only column.
alter table lawyeon_messenger.messages
  add column edited_at timestamptz,
  add column deleted_at timestamptz,
  add column revision integer not null default 0 check (revision >= 0);

create table lawyeon_messenger.message_pins (
  message_id uuid primary key,
  channel_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (channel_id, message_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
create index message_pins_channel_idx on lawyeon_messenger.message_pins(channel_id, created_at desc);
create table lawyeon_messenger.message_saves (
  staff_id uuid not null references lawyeon_messenger.staff(id),
  message_id uuid not null,
  channel_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (staff_id, message_id),
  foreign key (channel_id, message_id) references lawyeon_messenger.messages(channel_id,id) on delete cascade
);
create index message_saves_staff_idx on lawyeon_messenger.message_saves(staff_id, created_at desc);
alter table lawyeon_messenger.message_pins enable row level security;
alter table lawyeon_messenger.message_saves enable row level security;
revoke all on lawyeon_messenger.message_pins, lawyeon_messenger.message_saves
  from public, anon, authenticated, service_role, lawyeon_messenger_runtime;
grant select on lawyeon_messenger.message_pins, lawyeon_messenger.message_saves to lawyeon_messenger_runtime;

create policy pins_for_members on lawyeon_messenger.message_pins for select
  to lawyeon_messenger_runtime using (lawyeon_messenger.is_member(channel_id, false));
create policy saves_for_owner on lawyeon_messenger.message_saves for select
  to lawyeon_messenger_runtime using (staff_id=(select lawyeon_messenger.actor())
    and lawyeon_messenger.is_member(channel_id, false));
create policy files_of_visible_messages on lawyeon_messenger.message_files as restrictive for select
  to lawyeon_messenger_runtime using (exists (
    select 1 from lawyeon_messenger.messages msg
    where msg.channel_id=message_files.channel_id and msg.id=message_files.message_id and msg.deleted_at is null
  ));

-- The Edge role has no general UPDATE permission on messages. Only these operations
-- may change an existing row, after rechecking the current person and channel.
create function lawyeon_messenger.change_message(
  p_channel uuid, p_message uuid, p_action text, p_body text, p_revision integer, p_active boolean
) returns void language plpgsql security definer set search_path='' as $$
declare
  me uuid := lawyeon_messenger.actor();
  item lawyeon_messenger.messages%rowtype;
  new_body text;
begin
  if p_action is null or p_action not in ('edit','delete','pin','save') then
    raise exception using errcode='22023', message='Unknown message operation';
  end if;
  if me is null or not lawyeon_messenger.is_member(p_channel, p_action <> 'save') then
    raise exception using errcode='42501', message='Channel access required';
  end if;
  select * into item from lawyeon_messenger.messages where channel_id=p_channel and id=p_message for update;
  if not found then raise exception using errcode='P0002', message='Message unavailable'; end if;
  if p_action in ('edit','delete') then
    if item.actor_id<>me or item.display_author<>'staff' then
      raise exception using errcode='42501', message='Only the author may change a message';
    end if;
    if item.deleted_at is not null then
      if p_action='delete' then return; end if;
      raise exception using errcode='P0002', message='Message removed';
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
revoke all on function lawyeon_messenger.change_message(uuid,uuid,text,text,integer,boolean)
  from public, anon, authenticated, service_role;
grant execute on function lawyeon_messenger.change_message(uuid,uuid,text,text,integer,boolean)
  to lawyeon_messenger_runtime;
