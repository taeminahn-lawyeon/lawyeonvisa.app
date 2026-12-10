-- Staged only. Run on an isolated Postgres/Supabase branch before production.
-- The service (not the browser) verifies a Google login and sets
-- lawyeon_messenger.google_subject from the verified Google token in each DB transaction.
begin;

create schema lawyeon_messenger;
revoke all on schema lawyeon_messenger from public, anon, authenticated, service_role;

create role lawyeon_messenger_runtime nologin;
grant usage on schema lawyeon_messenger to lawyeon_messenger_runtime;

create table lawyeon_messenger.staff (
  id uuid primary key default gen_random_uuid(),
  google_subject text not null unique check (char_length(google_subject) between 1 and 255),
  email text not null unique check (email = lower(email) and email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  enabled boolean not null default false,
  can_post_as_relo boolean not null default false
);

create table lawyeon_messenger.channels (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('announcement', 'case', 'direct')),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  created_at timestamptz not null default now()
);

create table lawyeon_messenger.channel_members (
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  staff_id uuid not null references lawyeon_messenger.staff(id),
  can_post boolean not null default true,
  primary key (channel_id, staff_id)
);
create index channel_members_staff_idx on lawyeon_messenger.channel_members (staff_id, channel_id);

create table lawyeon_messenger.messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  parent_id uuid,
  actor_id uuid not null references lawyeon_messenger.staff(id),
  -- This is a displayed source, not a second login or independent caller.
  display_author text not null default 'staff' check (display_author in ('staff','relo')),
  body text not null check (char_length(btrim(body)) between 1 and 12000),
  created_at timestamptz not null default now(),
  unique (channel_id, id),
  foreign key (channel_id, parent_id) references lawyeon_messenger.messages(channel_id, id),
  check (parent_id is null or parent_id <> id)
);
create index messages_channel_time_idx on lawyeon_messenger.messages (channel_id, created_at desc, id desc);
create index messages_parent_time_idx on lawyeon_messenger.messages (channel_id, parent_id, created_at, id);
create index messages_actor_idx on lawyeon_messenger.messages (actor_id);

alter table lawyeon_messenger.staff enable row level security;
alter table lawyeon_messenger.channels enable row level security;
alter table lawyeon_messenger.channel_members enable row level security;
alter table lawyeon_messenger.messages enable row level security;

create function lawyeon_messenger.actor()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select id
  from lawyeon_messenger.staff
  where enabled and google_subject = nullif(current_setting('lawyeon_messenger.google_subject', true), '');
$$;

create function lawyeon_messenger.is_member(requested_channel uuid, require_post boolean default false)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from lawyeon_messenger.channel_members
    where channel_id = requested_channel and staff_id = lawyeon_messenger.actor()
      and (not require_post or can_post)
  );
$$;

create function lawyeon_messenger.relo_allowed()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select can_post_as_relo from lawyeon_messenger.staff where id = lawyeon_messenger.actor()), false);
$$;

revoke all on function lawyeon_messenger.actor(), lawyeon_messenger.is_member(uuid, boolean), lawyeon_messenger.relo_allowed() from public, anon, authenticated, service_role;
grant execute on function lawyeon_messenger.actor(), lawyeon_messenger.is_member(uuid, boolean), lawyeon_messenger.relo_allowed() to lawyeon_messenger_runtime;

create policy staff_self on lawyeon_messenger.staff for select
to lawyeon_messenger_runtime using (id = lawyeon_messenger.actor());

create policy channels_members on lawyeon_messenger.channels for select
to lawyeon_messenger_runtime using (lawyeon_messenger.is_member(id, false));

create policy memberships_self on lawyeon_messenger.channel_members for select
to lawyeon_messenger_runtime using (staff_id = lawyeon_messenger.actor());

create policy messages_members on lawyeon_messenger.messages for select
to lawyeon_messenger_runtime using (lawyeon_messenger.is_member(channel_id, false));

create policy messages_author on lawyeon_messenger.messages for insert
to lawyeon_messenger_runtime with check (
    actor_id = lawyeon_messenger.actor()
    and lawyeon_messenger.is_member(channel_id, true)
    and (display_author = 'staff' or lawyeon_messenger.relo_allowed())
);

revoke all on all tables in schema lawyeon_messenger from public, anon, authenticated, service_role;
grant select on lawyeon_messenger.staff, lawyeon_messenger.channels, lawyeon_messenger.channel_members, lawyeon_messenger.messages to lawyeon_messenger_runtime;
grant insert (channel_id, parent_id, actor_id, display_author, body) on lawyeon_messenger.messages to lawyeon_messenger_runtime;
-- No UPDATE/DELETE grants to the service. A separate, approved retention
-- process can manage deletion. Do not store credentials in this migration.

commit;
),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  enabled boolean not null default false,
  can_post_as_relo boolean not null default false
);

create table lawyeon_messenger.channels (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('announcement', 'case', 'direct')),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  created_at timestamptz not null default now()
);

create table lawyeon_messenger.channel_members (
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  staff_id uuid not null references lawyeon_messenger.staff(id),
  can_post boolean not null default true,
  primary key (channel_id, staff_id)
);
create index channel_members_staff_idx on lawyeon_messenger.channel_members (staff_id, channel_id);

create table lawyeon_messenger.messages (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references lawyeon_messenger.channels(id) on delete cascade,
  parent_id uuid,
  actor_id uuid not null references lawyeon_messenger.staff(id),
  -- This is a displayed source, not a second login or independent caller.
  display_author text not null default 'staff' check (display_author in ('staff','relo')),
  body text not null check (char_length(btrim(body)) between 1 and 12000),
  created_at timestamptz not null default now(),
  unique (channel_id, id),
  foreign key (channel_id, parent_id) references lawyeon_messenger.messages(channel_id, id),
  check (parent_id is null or parent_id <> id)
);
create index messages_channel_time_idx on lawyeon_messenger.messages (channel_id, created_at desc, id desc);
create index messages_parent_time_idx on lawyeon_messenger.messages (channel_id, parent_id, created_at, id);
create index messages_actor_idx on lawyeon_messenger.messages (actor_id);

alter table lawyeon_messenger.staff enable row level security;
alter table lawyeon_messenger.channels enable row level security;
alter table lawyeon_messenger.channel_members enable row level security;
alter table lawyeon_messenger.messages enable row level security;

create function lawyeon_messenger.actor()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select id
  from lawyeon_messenger.staff
  where enabled and google_subject = nullif(current_setting('lawyeon_messenger.google_subject', true), '');
$$;

create function lawyeon_messenger.is_member(requested_channel uuid, require_post boolean default false)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from lawyeon_messenger.channel_members
    where channel_id = requested_channel and staff_id = lawyeon_messenger.actor()
      and (not require_post or can_post)
  );
$$;

create function lawyeon_messenger.relo_allowed()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select can_post_as_relo from lawyeon_messenger.staff where id = lawyeon_messenger.actor()), false);
$$;

revoke all on function lawyeon_messenger.actor(), lawyeon_messenger.is_member(uuid, boolean), lawyeon_messenger.relo_allowed() from public, anon, authenticated, service_role;
grant execute on function lawyeon_messenger.actor(), lawyeon_messenger.is_member(uuid, boolean), lawyeon_messenger.relo_allowed() to lawyeon_messenger_runtime;

create policy staff_self on lawyeon_messenger.staff for select
to lawyeon_messenger_runtime using (id = lawyeon_messenger.actor());

create policy channels_members on lawyeon_messenger.channels for select
to lawyeon_messenger_runtime using (lawyeon_messenger.is_member(id, false));

create policy memberships_self on lawyeon_messenger.channel_members for select
to lawyeon_messenger_runtime using (staff_id = lawyeon_messenger.actor());

create policy messages_members on lawyeon_messenger.messages for select
to lawyeon_messenger_runtime using (lawyeon_messenger.is_member(channel_id, false));

create policy messages_author on lawyeon_messenger.messages for insert
to lawyeon_messenger_runtime with check (
    actor_id = lawyeon_messenger.actor()
    and lawyeon_messenger.is_member(channel_id, true)
    and (display_author = 'staff' or lawyeon_messenger.relo_allowed())
);

revoke all on all tables in schema lawyeon_messenger from public, anon, authenticated, service_role;
grant select on lawyeon_messenger.staff, lawyeon_messenger.channels, lawyeon_messenger.channel_members, lawyeon_messenger.messages to lawyeon_messenger_runtime;
grant insert (channel_id, parent_id, actor_id, display_author, body) on lawyeon_messenger.messages to lawyeon_messenger_runtime;
-- No UPDATE/DELETE grants to the service. A separate, approved retention
-- process can manage deletion. Do not store credentials in this migration.

commit;
