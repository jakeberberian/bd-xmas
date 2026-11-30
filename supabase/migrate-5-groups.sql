-- Groups batch: shared comments, tagging + inbox, welcome notes, sign-out-everywhere,
-- code-guess throttle, and the Insights query.
-- Paste into Supabase > SQL Editor > New query, then click Run. Safe to run more than once.

alter table people add column if not exists session_ver int not null default 0;

alter table families add column if not exists welcome text not null default '';

-- family_id null = "everyone who can see the list". Set = "just that group".
alter table comments alter column family_id drop not null;
alter table comments add column if not exists mentions text[] not null default '{}';

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  person text not null references people(name) on update cascade on delete cascade,
  kind text not null default 'tag',
  from_person text references people(name) on update cascade on delete set null,
  item_id uuid references items(id) on delete cascade,
  comment_id uuid references comments(id) on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_person_idx on notifications(person, created_at desc);
alter table notifications enable row level security;

-- Wrong-code tracking, keyed by a hash of the visitor's address. Never stores the address itself.
create table if not exists throttle (
  key text primary key,
  fails int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table throttle enable row level security;

grant all on all tables in schema public to service_role;

create or replace function admin_insights()
returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'totals', jsonb_build_object(
      'people', (select count(*) from people),
      'with_pin', (select count(*) from people where pin_hash is not null),
      'groups', (select count(*) from families),
      'items', (select count(*) from items where not removed),
      'claims', (select count(*) from claims),
      'comments', (select count(*) from comments),
      'tags', (select coalesce(sum(cardinality(mentions)), 0) from comments),
      'reactions', (select count(*) from reactions)
    ),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('d', x.d, 'n', x.n) order by x.d)
      from (
        select g::date as d,
          (select count(distinct e.person) from events e
            where e.person is not null and e.type in ('app_open', 'login_ok')
              and (e.at at time zone 'America/New_York')::date = g::date) as n
        from generate_series((now() at time zone 'America/New_York')::date - 29, (now() at time zone 'America/New_York')::date, interval '1 day') g
      ) x
    ), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('h', h.h, 'n', h.n) order by h.h)
      from (
        select s as h,
          (select count(*) from events e
            where e.type in ('app_open', 'login_ok') and e.at > now() - interval '30 days'
              and extract(hour from e.at at time zone 'America/New_York')::int = s) as n
        from generate_series(0, 23) s
      ) h
    ), '[]'::jsonb),
    'actions', coalesce((
      select jsonb_agg(jsonb_build_object('type', a.type, 'n', a.n) order by a.n desc)
      from (
        select type, count(*) as n from events
        where at > now() - interval '30 days'
          and type in ('claim', 'unclaim', 'comment', 'react', 'tag_sent', 'item_add', 'item_edit', 'item_remove',
                       'reorder', 'status', 'spent', 'budget', 'inbox_open', 'family_joined', 'family_created')
        group by type
      ) a
    ), '[]'::jsonb),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('device', d.device, 'n', d.n) order by d.n desc)
      from (
        select case when details->>'installed' = 'true' then 'Home screen app'
                    when details->>'device' = 'mobile' then 'Phone browser'
                    when details->>'device' = 'desktop' then 'Computer'
                    else 'Unknown' end as device,
               count(distinct person) as n
        from events
        where type in ('app_open', 'login_ok') and person is not null and at > now() - interval '30 days'
        group by 1
      ) d
    ), '[]'::jsonb),
    'funnel', jsonb_build_array(
      jsonb_build_object('step', 'Added to a group', 'n', (select count(*) from people)),
      jsonb_build_object('step', 'Picked a PIN', 'n', (select count(*) from people where pin_hash is not null)),
      jsonb_build_object('step', 'Added a gift to their list', 'n', (select count(distinct owner) from items)),
      jsonb_build_object('step', 'Claimed a gift', 'n', (select count(distinct person) from claims)),
      jsonb_build_object('step', 'Wrote a comment', 'n', (select count(distinct author) from comments))
    ),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object('name', f.name, 'members', f.m) order by f.m desc)
      from (select fam.name, (select count(*) from memberships ms where ms.family_id = fam.id) as m from families fam) f
    ), '[]'::jsonb)
  );
$$;
revoke all on function admin_insights() from public;
grant execute on function admin_insights() to service_role;

select count(*) as groups from families;
