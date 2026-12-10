-- Read cursors belong to a person. Reactions are visible to channel members.
create table lawyeon_messenger.channel_reads (
  channel_id uuid not null,
  staff_id uuid not null references lawyeon_messenger.staff(id),
  read_id uuid not null,
  read_at timestamptz not null,
  primary key (staff_id, channel_id),
  foreign key (channel_id, read_id) references lawyeon_messenger.messages(channel_id, id) on delete cascade
);

create table lawyeon_messenger.reactions (
  channel_id uuid not null,
  message_id uuid not null,
  emoji text not null check (emoji in ('👍','✅','👀','🙌','❤️','🎉','🙏','💡')),
  staff_id uuid not null references lawyeon_messenger.staff(id),
  primary key (message_id, emoji, staff_id),
  foreign key (channel_id, message_id) references lawyeon_messenger.messages(channel_id, id) on delete cascade
);

alter table lawyeon_messenger.channel_reads enable row level security;
alter table lawyeon_messenger.reactions enable row level security;
revoke all on lawyeon_messenger.channel_reads, lawyeon_messenger.reactions from public, anon, authenticated, service_role;
grant select, insert, update (read_id, read_at) on lawyeon_messenger.channel_reads to lawyeon_messenger_runtime;
grant select, insert, delete on lawyeon_messenger.reactions to lawyeon_messenger_runtime;

create policy read_own on lawyeon_messenger.channel_reads for select to lawyeon_messenger_runtime
using (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, false));
create policy insert_read_own on lawyeon_messenger.channel_reads for insert to lawyeon_messenger_runtime
with check (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, false));
create policy update_read_own on lawyeon_messenger.channel_reads for update to lawyeon_messenger_runtime
using (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, false))
with check (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, false));
create policy view_channel_reactions on lawyeon_messenger.reactions for select to lawyeon_messenger_runtime
using (lawyeon_messenger.is_member(channel_id, false));
create policy insert_own_reaction on lawyeon_messenger.reactions for insert to lawyeon_messenger_runtime
with check (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, true));
create policy remove_own_reaction on lawyeon_messenger.reactions for delete to lawyeon_messenger_runtime
using (staff_id = (select lawyeon_messenger.actor()) and lawyeon_messenger.is_member(channel_id, true));
