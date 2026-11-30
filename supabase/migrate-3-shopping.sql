-- Adds My Shopping (statuses, spending, budgets), shop-by date and the admin usage view.
-- Paste into Supabase > SQL Editor > New query, then Run. Safe to run more than once.

alter table claims add column if not exists status text not null default 'planned';
alter table claims add column if not exists spent numeric(10,2);
do $$ begin
  alter table claims add constraint claims_status_check check (status in ('planned','bought','wrapped','given'));
exception when duplicate_object then null; end $$;

create table if not exists budgets (
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null default '',   -- '' means the overall budget
  amount numeric(10,2) not null,
  primary key (person, for_person)
);

create table if not exists settings (
  key text primary key,
  value text not null default ''
);

alter table budgets enable row level security;
alter table settings enable row level security;
grant all on budgets to service_role;
grant all on settings to service_role;

create or replace function admin_usage()
returns table (
  name text, has_pin boolean, last_seen timestamptz, locked_until timestamptz,
  first_sign_in timestamptz, wrong_pins bigint, lockouts bigint, logins bigint,
  active_days bigint, items bigint, unclaimed bigint
)
language sql stable as $$
  select p.name,
    p.pin_hash is not null,
    p.last_seen,
    p.locked_until,
    (select min(e.at) from events e where e.person = p.name and e.type = 'login_ok'),
    (select count(*) from events e where e.person = p.name and e.type = 'login_fail'),
    (select count(*) from events e where e.person = p.name and e.type = 'lockout'),
    (select count(*) from events e where e.person = p.name and e.type = 'login_ok'),
    (select count(distinct (e.at at time zone 'America/New_York')::date) from events e where e.person = p.name and e.type in ('app_open', 'login_ok')),
    (select count(*) from items i where i.owner = p.name and not i.removed),
    (select count(*) from items i where i.owner = p.name and not i.removed and not exists (select 1 from claims c where c.item_id = i.id))
  from people p order by p.name;
$$;
revoke all on function admin_usage() from public;
grant execute on function admin_usage() to service_role;
