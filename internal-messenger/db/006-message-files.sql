-- Files inherit the channel and lifetime of the message that carries them.
alter table lawyeon_messenger.messages
  add column attachment_only boolean not null default false;
grant insert (attachment_only) on lawyeon_messenger.messages to lawyeon_messenger_runtime;

create table lawyeon_messenger.message_files (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null,
  message_id uuid not null,
  position smallint not null check (position between 0 and 3),
  name text not null check (length(btrim(name)) between 1 and 240),
  bytes bytea not null check (octet_length(bytes) between 1 and 10485760),
  size integer generated always as (octet_length(bytes)) stored,
  checksum bytea generated always as (sha256(bytes)) stored,
  foreign key (channel_id, message_id)
    references lawyeon_messenger.messages(channel_id, id) on delete cascade,
  unique (message_id, position)
);
alter table lawyeon_messenger.message_files enable row level security;
revoke all on lawyeon_messenger.message_files from public, anon, authenticated, service_role;
grant select, insert (channel_id, message_id, position, name, bytes)
  on lawyeon_messenger.message_files to lawyeon_messenger_runtime;

create policy read_channel_message_files on lawyeon_messenger.message_files
for select to lawyeon_messenger_runtime
using (lawyeon_messenger.is_member(channel_id, false));

create policy attach_to_own_message on lawyeon_messenger.message_files
for insert to lawyeon_messenger_runtime
with check (
  lawyeon_messenger.is_member(channel_id, true)
  and exists (
    select 1 from lawyeon_messenger.messages m
     where m.id = message_files.message_id and m.channel_id = message_files.channel_id
       and m.actor_id = (select lawyeon_messenger.actor()) and m.display_author = 'staff'
  )
);
