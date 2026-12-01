-- Christmas gift lists: database setup.
-- Paste this whole file into Supabase > SQL Editor > New query, then click Run.
-- Safe to run once on a fresh project.

create table people (
  name text primary key,   -- internal handle, unique. Never shown.
  label text,              -- the name people see; may repeat.
  share_id text unique,    -- random id used in list links (/l/<id>).
  public_on boolean not null default false,  -- true = anyone with the link can see a read-only copy.
  pin_hash text,
  fails int not null default 0,
  locked_until timestamptz,
  last_seen timestamptz,
  session_ver int not null default 0,
  created_at timestamptz not null default now()
);

create table items (
  id uuid primary key default gen_random_uuid(),
  owner text not null references people(name) on update cascade on delete cascade,
  name text not null,
  specs text not null default '',
  price text not null default '',
  notes text not null default '',
  links jsonb not null default '[]',
  mode text not null default 'one' check (mode in ('one','several','group')),
  removed boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create table claims (
  item_id uuid not null references items(id) on delete cascade,
  person text not null references people(name) on update cascade on delete cascade,
  status text not null default 'planned' check (status in ('planned','bought','received','wrapped','given')),
  spent numeric(10,2),
  covered boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (item_id, person)
);

create table families (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  shop_by text not null default '',
  welcome text not null default '',
  created_by text,
  created_at timestamptz not null default now()
);
create table memberships (
  family_id uuid not null references families(id) on delete cascade,
  person text not null references people(name) on update cascade on delete cascade,
  role text not null default 'member' check (role in ('admin', 'member')),
  joined_at timestamptz not null default now(),
  primary key (family_id, person)
);
create index memberships_person_idx on memberships(person);

create table comments (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  author text not null references people(name) on update cascade on delete cascade,
  family_id uuid references families(id) on delete cascade,
  body text not null,
  mentions text[] not null default '{}',
  created_at timestamptz not null default now(),
  edited_at timestamptz
);

create table reactions (
  comment_id uuid not null references comments(id) on delete cascade,
  person text not null references people(name) on update cascade on delete cascade,
  emoji text not null,
  primary key (comment_id, person, emoji)
);

create table events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  type text not null,
  person text,
  details jsonb not null default '{}',
  version text
);
create index events_type_at_idx on events(type, at desc);
create index events_person_at_idx on events(person, at desc);

create table budgets (
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null default '',
  amount numeric(10,2) not null,
  primary key (person, for_person)
);
create table shop_done (
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null references people(name) on update cascade on delete cascade,
  primary key (person, for_person)
);
create table shop_extras (
  id uuid primary key default gen_random_uuid(),
  person text not null references people(name) on update cascade on delete cascade,
  for_person text not null references people(name) on update cascade on delete cascade,
  name text not null,
  status text not null default 'planned' check (status in ('planned','bought','received','wrapped')),
  spent numeric(10,2),
  created_at timestamptz not null default now()
);
create index shop_extras_person_idx on shop_extras(person);
create table settings (key text primary key, value text not null default '');

create index items_owner_idx on items(owner);
create index claims_item_idx on claims(item_id);
create index comments_item_idx on comments(item_id);

-- Lock the tables down. Only the server (using the secret key) can read or write.
-- With row level security on and no policies, the public keys can do nothing.
alter table people enable row level security;
alter table items enable row level security;
alter table claims enable row level security;
alter table comments enable row level security;
alter table reactions enable row level security;
alter table events enable row level security;
alter table families enable row level security;
alter table memberships enable row level security;
alter table budgets enable row level security;
alter table shop_done enable row level security;
alter table shop_extras enable row level security;
alter table settings enable row level security;

-- Let the server (secret key, role service_role) use the tables.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- Starting data, imported from the Google Sheet.
insert into people (name, created_at) values
  ($q$Mom$q$, now() + interval '0 seconds'),
  ($q$Dad$q$, now() + interval '1 seconds'),
  ($q$Jake$q$, now() + interval '2 seconds'),
  ($q$Kat$q$, now() + interval '3 seconds'),
  ($q$Elizabeth$q$, now() + interval '4 seconds'),
  ($q$Devin$q$, now() + interval '5 seconds');

insert into items (owner, name, specs, price, notes, links, mode, position) values
  ($q$Mom$q$, $q$Long USB-C power cord$q$, $q$Longer than 6' I guess$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$one$q$, 1),
  ($q$Mom$q$, $q$External/flash drive for photos$q$, $q$$q$, $q$$q$, $q$I need to free up storage space on my phone & gmail$q$, $q$[]$q$::jsonb, $q$one$q$, 2),
  ($q$Mom$q$, $q$Small teapot with built-in strainer$q$, $q$$q$, $q$$25-30$q$, $q$I don't have a strong preference other than wanting it to be a personal size one, 24 ounces or less$q$, $q$[{"label":"Teapot 1","url":"https://looseleafteamarket.com/products/tealyra-pluto-porcelain-teapot?variant=29157377769577"},{"label":"Teapot 2","url":"https://teaforte.com/products/tea-accessories-teapots-fiore-teapot-with-infuser-stone-blue-715860"},{"label":"Teapot 3","url":"https://www.englishteastore.com/products/amsterdam-2-cup-infuser-teapot-cadet-blue?variant=49793444905238"}]$q$::jsonb, $q$one$q$, 3),
  ($q$Mom$q$, $q$Low rise ankle socks - not no shows (they don't need to be fancy)$q$, $q$Like these Bombas$q$, $q$$5-10/pair$q$, $q$They don't have to be Bombas but they are having a 25% off everything sale right now$q$, $q$[{"label":"Bombas","url":"https://bombas.com/products/womens-classic-marls-ankle-four-pack?variant=plum-moss-mix&size=m"}]$q$::jsonb, $q$one$q$, 4),
  ($q$Dad$q$, $q$AmazonBasics 3 Speed Air Circulator$q$, $q$$q$, $q$$16$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/gp/product/B082MY2MX3/ref=ox_sc_saved_title_10?smid=ATVPDKIKX0DER&th=1"}]$q$::jsonb, $q$one$q$, 5),
  ($q$Jake$q$, $q$Klein Impact Screwdriver/Nut Driver$q$, $q$$q$, $q$$20$q$, $q$$q$, $q$[{"label":"Lowe's","url":"https://www.lowes.com/pd/Klein-Tools-11-in-1-Blackout-Impact-Rated-Multi-Bit-Screwdriver-Nut-Driver/5019573433"}]$q$::jsonb, $q$one$q$, 6),
  ($q$Jake$q$, $q$EA FC 27 - PS5 (disc)$q$, $q$$q$, $q$$30$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/gp/product/B0H9SYK5Q7?th=1"}]$q$::jsonb, $q$one$q$, 7),
  ($q$Jake$q$, $q$RED DRAGON Pegasus Series darts$q$, $q$Switch Point, 23G$q$, $q$$45$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/dp/B0GYDLF1BC/?th=1"}]$q$::jsonb, $q$one$q$, 8),
  ($q$Jake$q$, $q$Newcastle dart flights$q$, $q$Set of 3$q$, $q$$2.19$q$, $q$Kat may get these while in England$q$, $q$[]$q$::jsonb, $q$one$q$, 9),
  ($q$Jake$q$, $q$DEWALT Keyring Bit Holder Set$q$, $q$$q$, $q$$15$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/DEWALT-Keyring-Holder-Durable-DWAFHLDKC5/dp/B0FSNXD7YR/"}]$q$::jsonb, $q$one$q$, 10),
  ($q$Jake$q$, $q$Madden 27 - PS5 (disc)$q$, $q$$q$, $q$$30$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/gp/product/B0H2K3RD7C/?th=1"}]$q$::jsonb, $q$one$q$, 11),
  ($q$Jake$q$, $q$DEWALT Right Angle Attachment, Flex Shaft$q$, $q$$q$, $q$$24$q$, $q$$q$, $q$[{"label":"Amazon","url":"https://www.amazon.com/DEWALT-DWARAFS-Right-Angle-Shaft/dp/B013UBXU3E?th=1"}]$q$::jsonb, $q$one$q$, 12),
  ($q$Kat$q$, $q$Katabatic Alsek 22 F Quilt$q$, $q$Size: 6'
Fill: 850 FP
Color: Blue$q$, $q$$409$q$, $q$Should go down to $327-$348 on November 23rd
Not worth it if the deal isn't there$q$, $q$[{"label":"Katabatic","url":"https://katabaticgear.com/products/alsek-ultralight-quilt?variant=34495163629613"}]$q$::jsonb, $q$one$q$, 13),
  ($q$Kat$q$, $q$Burrow Top Quilt$q$, $q$Outershell color: Blue
Innershell color: Gray
Fill: 850
Temperature: 20
Size: Standard
Footbox Style: Sewn
Include draft collar and ground pad$q$, $q$$379 (pre black friday)$q$, $q$Other sleeping quilt option if the Katabatic isn't on sale/out of stock
Color doesn't matter that much just go for 10D
If not on sale, then maybe not worth it?$q$, $q$[{"label":"Hammock Gear","url":"https://hammockgear.com/product/burrow/"}]$q$::jsonb, $q$one$q$, 14),
  ($q$Kat$q$, $q$Zen bivy$q$, $q$Need to check spec$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$one$q$, 15),
  ($q$Kat$q$, $q$Beale Espresso$q$, $q$$q$, $q$$73$q$, $q$probably cheaper w REI sale$q$, $q$[{"label":"REI","url":"https://www.rei.com/product/C02802/beal-expresso-fit-lanyard?sku=C028020001"}]$q$::jsonb, $q$one$q$, 16),
  ($q$Kat$q$, $q$Shell jacket (3 options)$q$, $q$Medium$q$, $q$$180 / $146 / $185$q$, $q$On sale, diff website, also have it on backcountry$q$, $q$[{"label":"#1 Shell Jacket ($180)","url":"https://rab.equipment/us/womens-firewall-waterproof-jacket"},{"label":"#2 Cyclone Shell Jacket ($146)","url":"https://www.revolutionrace.com/women/jackets/shell-jackets/cyclone-3l-shell-jacket-women?size=3XL&color=2593"},{"label":"#3 Helly Hansen Shell ($185)","url":"https://www.hellyhansen.com/en_us/w-verglas-infinity-jkt-20-63381?color=627688"},{"label":"On sale at CampSaver","url":"https://www.campsaver.com/rab-firewall-jacket-womens.html?_iv_color=plum&_iv_womens-clothing-size=medium-us&_iv_code=1CC-W3J-RAB0797-QWI-09-PMU-12"}]$q$::jsonb, $q$one$q$, 17),
  ($q$Kat$q$, $q$Shoes$q$, $q$$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$one$q$, 18),
  ($q$Kat$q$, $q$Black Diamond Sequence Pants$q$, $q$$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$one$q$, 19),
  ($q$Kat$q$, $q$Teva slip-ons$q$, $q$$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$one$q$, 20),
  ($q$Kat$q$, $q$Black Diamond 15L backpack$q$, $q$Blue, good for multi pitch climbing$q$, $q$$159 with sale$q$, $q$Check this out!$q$, $q$[{"label":"REI","url":"https://mobile.rei.com/AkCd/91uit3zz"}]$q$::jsonb, $q$one$q$, 21),
  ($q$Elizabeth$q$, $q$Dossier Silver Rain Perfume$q$, $q$$q$, $q$$19.50 (sale)$q$, $q$$q$, $q$[{"label":"Link","url":"https://ctrk.klclick.com/l/01M7WSF253AP4PTXYQ1DGYAWXE_4"}]$q$::jsonb, $q$one$q$, 22),
  ($q$Elizabeth$q$, $q$British GP Tickets$q$, $q$7/02-7/04, obviously just like 1 big present, could also get some UK college tours in if I have offers anywhere...$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$group$q$, 23),
  ($q$Elizabeth$q$, $q$Clothes$q$, $q$Size small for basically anything$q$, $q$$q$, $q$$q$, $q$[{"label":"Sizing doc","url":"https://docs.google.com/document/d/1-FSOmZgVmgW1yEoZ-0kRM0eswd8hyBNLq9nkLt-ECao/edit?usp=drivesdk"}]$q$::jsonb, $q$several$q$, 24),
  ($q$Elizabeth$q$, $q$Tomodachi Life: Living the Dream$q$, $q$$q$, $q$$30 (sale on this link)$q$, $q$$q$, $q$[{"label":"Link","url":"https://azdiscountusa.com/product/tomodachi-life-living-the-dream-nintendo-switch-nintendo-switch-oled-model-nintendo-switch-lite-nintendo-switch-2/?attribute_software-format=Physical&variation_id=49412"}]$q$::jsonb, $q$one$q$, 25),
  ($q$Elizabeth$q$, $q$CDs$q$, $q$Literally anything$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$several$q$, 26),
  ($q$Elizabeth$q$, $q$Any Lego set$q$, $q$$q$, $q$$q$, $q$$q$, $q$[]$q$::jsonb, $q$several$q$, 27);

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
alter function admin_usage() set search_path = public;
grant execute on function admin_usage() to service_role;

-- Put the seeded people into the first family.
do $$
declare fid uuid;
begin
  if not exists (select 1 from families) then
    insert into families (name, code, shop_by, created_by)
    values (
      'Berberian-Downs',
      'XMAS-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
      coalesce((select value from settings where key = 'shop_by'), ''),
      'Jake'
    ) returning id into fid;
    insert into memberships (family_id, person, role)
      select fid, name, case when name = 'Jake' then 'admin' else 'member' end from people;
    update comments set family_id = fid where family_id is null;
  end if;
end $$;

-- Notifications, code throttle, insights
create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  person text not null references people(name) on update cascade on delete cascade,
  kind text not null default 'tag',
  from_person text references people(name) on update cascade on delete set null,
  item_id uuid references items(id) on delete cascade,
  comment_id uuid references comments(id) on delete cascade,
  read_at timestamptz,
  answered_at timestamptz,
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

-- Year rollover. Saves a snapshot of the year into year_archive, then clears the live data
-- so the next Christmas starts fresh. People, groups and memberships stay.
-- Run once in the SQL Editor.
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

-- Hardening: pin the search path on the admin functions and index the foreign keys
-- that deletes and lookups walk through.
alter function admin_usage() set search_path = public;
alter function admin_insights() set search_path = public;
create index if not exists claims_person_idx on claims(person);
create index if not exists comments_author_idx on comments(author);
create index if not exists comments_family_idx on comments(family_id);
create index if not exists reactions_person_idx on reactions(person);
create index if not exists notifications_comment_idx on notifications(comment_id);
create index if not exists notifications_item_idx on notifications(item_id);
create index if not exists notifications_from_idx on notifications(from_person);
create index if not exists shop_done_for_idx on shop_done(for_person);
create index if not exists shop_extras_for_idx on shop_extras(for_person);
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
