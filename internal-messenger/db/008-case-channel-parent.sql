-- Channel hierarchy is organizational. Access continues to use each room's own memberships.
alter table lawyeon_messenger.channels
  add column if not exists parent_id uuid references lawyeon_messenger.channels(id) on delete restrict,
  add column if not exists is_case_root boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'lawyeon_messenger.channels'::regclass
                 and conname = 'channels_case_tree_check') then
    alter table lawyeon_messenger.channels add constraint channels_case_tree_check check (
      (parent_id is null or (kind = 'case' and id <> parent_id))
      and (not is_case_root or (kind = 'case' and parent_id is null))
    );
  end if;
end;
$$;
create unique index if not exists channels_single_case_root
  on lawyeon_messenger.channels(is_case_root) where is_case_root;
create index if not exists channels_case_parent_idx
  on lawyeon_messenger.channels(parent_id) where parent_id is not null;

-- Reserved room names can be resolved only once. A collision aborts the migration.
create unique index if not exists channels_workspace_names
  on lawyeon_messenger.channels(name) where kind = 'case' and name in (
    '사건 관리', '문의·수임', '센터 회의', '웹사이트·마케팅', '회계·정산', '메신저 기능 확인'
  );

create or replace function lawyeon_messenger.assign_case_parent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind <> 'case' then return new; end if;
  if new.name = '사건 관리' then
    if not exists (select 1 from lawyeon_messenger.staff
                   where id = new.created_by and enabled and can_manage_staff) then
      raise exception '사건 관리 채널은 센터 관리자만 개설할 수 있습니다.' using errcode = '42501';
    end if;
    perform pg_advisory_xact_lock(318724, 8);
    new.is_case_root := true;
  elsif new.name not in ('문의·수임','센터 회의','웹사이트·마케팅','회계·정산','메신저 기능 확인') then
    select id into new.parent_id from lawyeon_messenger.channels where is_case_root;
    if not found then
      -- Serialize only bootstrap, so an insert racing first-time root creation is attached.
      perform pg_advisory_xact_lock(318724, 8);
      select id into new.parent_id from lawyeon_messenger.channels where is_case_root;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function lawyeon_messenger.assign_case_parent()
  from public, anon, authenticated, service_role, lawyeon_messenger_edge, lawyeon_messenger_runtime;
drop trigger if exists assign_case_parent on lawyeon_messenger.channels;
create trigger assign_case_parent before insert on lawyeon_messenger.channels
  for each row execute function lawyeon_messenger.assign_case_parent();

create or replace function lawyeon_messenger.attach_existing_cases() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update lawyeon_messenger.channels set parent_id = new.id
  where kind = 'case' and id <> new.id and parent_id is null
    and name not in ('문의·수임','센터 회의','웹사이트·마케팅','회계·정산','메신저 기능 확인');
  return null;
end;
$$;
revoke all on function lawyeon_messenger.attach_existing_cases()
  from public, anon, authenticated, service_role, lawyeon_messenger_edge, lawyeon_messenger_runtime;
drop trigger if exists attach_existing_cases on lawyeon_messenger.channels;
create trigger attach_existing_cases after insert or update of is_case_root on lawyeon_messenger.channels
  for each row when (new.is_case_root) execute function lawyeon_messenger.attach_existing_cases();

-- Bind the real parent only after checking its trusted creator. A blank installation
-- may defer creating the group until a workspace manager opens it.
do $$
declare
  candidate record;
begin
  select c.id, c.is_case_root, s.can_manage_staff as trusted into candidate
  from lawyeon_messenger.channels c
  left join lawyeon_messenger.staff s on s.id = c.created_by
  where c.kind = 'case' and c.name = '사건 관리';
  if found then
    if not candidate.is_case_root and candidate.trusted is not true then
      raise exception 'Check the creator of the reserved case group before applying this migration.';
    end if;
    update lawyeon_messenger.channels set is_case_root = true where id = candidate.id;
  end if;
end;
$$;
