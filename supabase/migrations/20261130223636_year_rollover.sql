create table if not exists year_archive (
  year int primary key,
  saved_at timestamptz not null default now(),
  data jsonb not null
);
alter table year_archive enable row level security;
grant all on year_archive to service_role;

create or replace function rollover_year(y int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into year_archive (year, data) values (y, jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('owner', owner, 'name', name, 'specs', specs, 'price', price, 'notes', notes, 'mode', mode, 'removed', removed, 'position', position)) from items), '[]'),
    'claims', coalesce((select jsonb_agg(jsonb_build_object('person', c.person, 'owner', i.owner, 'item', i.name, 'status', c.status, 'spent', c.spent)) from claims c join items i on i.id = c.item_id), '[]'),
    'extras', coalesce((select jsonb_agg(jsonb_build_object('person', person, 'for', for_person, 'name', name, 'status', status, 'spent', spent)) from shop_extras), '[]'),
    'budgets', coalesce((select jsonb_agg(jsonb_build_object('person', person, 'for', for_person, 'amount', amount)) from budgets), '[]'),
    'comment_count', (select count(*) from comments),
    'reaction_count', (select count(*) from reactions)))
  on conflict (year) do update set data = excluded.data, saved_at = now();
  delete from notifications;
  delete from shop_extras;
  delete from shop_done;
  delete from budgets;
  delete from reactions;
  delete from comments;
  delete from claims;
  delete from items;
  update families set shop_by = '';
end $$;
revoke all on function rollover_year(int) from public, anon, authenticated;
grant execute on function rollover_year(int) to service_role;
