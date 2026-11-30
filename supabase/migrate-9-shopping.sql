-- Shopping upgrades: a new "Received" status and a "done shopping for this person" check.
-- Run once in Supabase > SQL Editor.
alter table claims drop constraint if exists claims_status_check;
alter table claims add constraint claims_status_check check (status in ('planned','bought','received','wrapped','given'));
update claims set status = 'wrapped' where status = 'given';

create table if not exists shop_done (
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null references people(name) on update cascade on delete cascade,
  primary key (person, for_person)
);
alter table shop_done enable row level security;
grant all on shop_done to service_role;
