-- Gifts you buy on your own (not on someone's list). Private to the shopper.
-- Run once in Supabase > SQL Editor.
create table if not exists shop_extras (
  id uuid primary key default gen_random_uuid(),
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null references people(name) on update cascade on delete cascade,
  name text not null,
  status text not null default 'planned' check (status in ('planned','bought','received','wrapped')),
  spent numeric(10,2),
  created_at timestamptz not null default now()
);
create index if not exists shop_extras_person_idx on shop_extras(person);
alter table shop_extras enable row level security;
grant all on shop_extras to service_role;
