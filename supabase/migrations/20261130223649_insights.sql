-- Richer insights: funnel stages, gift pipeline, friction. Run once in the SQL Editor.
create or replace function admin_insights()
returns jsonb
language sql stable set search_path = public as $$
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
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object('pin', x.pin, 'items', x.items, 'claims', x.claims, 'n', x.n))
      from (
        select (p.pin_hash is not null) as pin,
               exists (select 1 from items i where i.owner = p.name and not i.removed) as items,
               exists (select 1 from claims c where c.person = p.name) as claims,
               count(*) as n
        from people p group by 1, 2, 3
      ) x
    ), '[]'::jsonb),
    'pipeline', (
      select jsonb_build_object(
        'listed', count(*),
        'unclaimed', count(*) filter (where st is null),
        'planned', count(*) filter (where st = 0),
        'bought', count(*) filter (where st = 1),
        'received', count(*) filter (where st = 2),
        'wrapped', count(*) filter (where st = 3))
      from (
        select i.id, (select max(case c.status when 'planned' then 0 when 'bought' then 1 when 'received' then 2 else 3 end)
                      from claims c where c.item_id = i.id) as st
        from items i where not i.removed
      ) q
    ),
    'friction', jsonb_build_object(
      'wrong_pins', (select count(*) from events where type = 'login_fail' and at > now() - interval '30 days'),
      'lockouts', (select count(*) from events where type = 'lockout' and at > now() - interval '30 days'),
      'wrong_codes', (select count(*) from events where type in ('code_miss', 'code_blocked') and at > now() - interval '30 days')
    ),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object('name', f.name, 'members', f.m) order by f.m desc)
      from (select fam.name, (select count(*) from memberships ms where ms.family_id = fam.id) as m from families fam) f
    ), '[]'::jsonb)
  );
$$;
revoke all on function admin_insights() from public;
grant execute on function admin_insights() to service_role;

-- Pin the search path on the older usage function too (Supabase security advisor).
alter function admin_usage() set search_path = public;
