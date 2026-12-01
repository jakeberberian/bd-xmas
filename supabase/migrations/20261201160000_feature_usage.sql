-- Feature usage for the Insights page: how many different people used each feature in the last 30 days.
create or replace function admin_features()
returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'features', coalesce((
      select jsonb_agg(jsonb_build_object('type', t.type, 'uses', t.uses, 'people', t.people))
      from (
        select type, count(*) as uses, count(distinct person) as people from events
        where at > now() - interval '30 days' and person is not null
          and type in ('claim', 'unclaim', 'comment', 'comment_edit', 'react', 'tag_sent', 'ask_owner', 'ask_answered',
                       'item_add', 'item_edit', 'reorder', 'set_mode', 'status', 'spent', 'budget', 'extra_add',
                       'inbox_open', 'family_joined', 'family_created')
        group by type
      ) t
    ), '[]'::jsonb),
    'public_lists', (select count(*) from people where public_on),
    'errors', (select count(*) from events where type = 'error' and at > now() - interval '30 days'),
    'conflicts', (select count(*) from events where type = 'conflict' and at > now() - interval '30 days')
  );
$$;
revoke all on function admin_features() from public;
alter function admin_features() set search_path = public;
grant execute on function admin_features() to service_role;
