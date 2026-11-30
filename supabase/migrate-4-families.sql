-- Adds families. Paste into Supabase > SQL Editor > New query, then Run.
-- Safe to run more than once. Everyone who is already in the app goes into one
-- family called "Berberian-Downs" (Jake is its admin). Old comments move there too.

create table if not exists families (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  shop_by text not null default '',
  created_by text,
  created_at timestamptz not null default now()
);

create table if not exists memberships (
  family_id uuid not null references families(id) on delete cascade,
  person text not null references people(name) on update cascade on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (family_id, person)
);
create index if not exists memberships_person_idx on memberships(person);

alter table comments add column if not exists family_id uuid references families(id) on delete cascade;

alter table families enable row level security;
alter table memberships enable row level security;
grant all on families to service_role;
grant all on memberships to service_role;

do $$
declare fid uuid;
begin
  if not exists (select 1 from families) then
    insert into families (name, code, shop_by, created_by)
    values (
      'Berberian-Downs',
      'XMAS-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
      '',
      'Jake'
    ) returning id into fid;
    -- carry over the old shop-by date, if the settings table exists
    if to_regclass('public.settings') is not null then
      execute 'update families set shop_by = coalesce((select value from settings where key = ''shop_by''), '''') where id = $1' using fid;
    end if;
    insert into memberships (family_id, person, role)
      select fid, name, case when name = 'Jake' then 'admin' else 'member' end from people;
    update comments set family_id = fid where family_id is null;
  end if;
end $$;

-- Your family code (send this to relatives):
select name, code from families order by created_at;
