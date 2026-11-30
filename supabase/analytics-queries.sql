-- Usage and health queries. Paste ONE at a time into Supabase > SQL Editor, then Run.
-- Times are Eastern. Vercel Analytics already covers page views, visitors, devices
-- and countries, so this file only has what Vercel can't see: who does what inside
-- the app, sign-in trouble, errors and conflicts.
-- "handle" is a person's hidden unique id (Kat, Kat~2, ...); "name" is what people see.

-- 1) HEALTH BY DAY: errors, claim conflicts, sign-in trouble vs. total activity
select (at at time zone 'America/New_York')::date as day,
       count(*) as events,
       count(*) filter (where type = 'error') as server_errors,
       count(*) filter (where type = 'conflict') as claim_conflicts,
       count(*) filter (where type = 'login_fail') as wrong_pins,
       count(*) filter (where type in ('lockout', 'login_blocked', 'code_blocked')) as lockouts_or_blocks,
       round(100.0 * count(*) filter (where type = 'error') / nullif(count(*), 0), 2) as error_pct
from events
group by 1 order by 1 desc limit 30;

-- 2) RECENT PROBLEMS: the last 50 errors, conflicts and blocks (details show which action failed)
select at at time zone 'America/New_York' as time, type, person as handle, details
from events
where type in ('error', 'conflict', 'code_blocked', 'login_blocked', 'lockout')
order by at desc limit 50;

-- 3) SIGN-IN FRICTION: wrong PINs, lockouts and people who gave up (wrong PIN, never got in afterward)
select coalesce(p.label, e.person) as name, e.person as handle,
       count(*) filter (where e.type = 'login_fail') as wrong_pins,
       count(*) filter (where e.type = 'lockout') as lockouts,
       count(*) filter (where e.type = 'login_ok') as sign_ins,
       max(e.at) filter (where e.type = 'login_ok') is null
         or max(e.at) filter (where e.type = 'login_fail') > max(e.at) filter (where e.type = 'login_ok') as stuck
from events e left join people p on p.name = e.person
where e.type in ('login_fail', 'lockout', 'login_ok') and e.person is not null
group by 1, 2
having count(*) filter (where e.type = 'login_fail') > 0
order by stuck desc, wrong_pins desc;

-- 4) WHO HASN'T STARTED: people added but no PIN picked yet, with their groups
select coalesce(p.label, p.name) as name, p.name as handle,
       (select string_agg(f.name, ', ' order by f.name) from memberships m join families f on f.id = m.family_id where m.person = p.name) as groups,
       p.created_at at time zone 'America/New_York' as added
from people p where p.pin_hash is null order by p.created_at;

-- 5) WHO'S ENGAGED: last seen, active days, and what each person has done (top to bottom = most to least active)
select coalesce(p.label, p.name) as name, p.name as handle,
       p.last_seen at time zone 'America/New_York' as last_seen,
       count(distinct (e.at at time zone 'America/New_York')::date) filter (where e.type in ('app_open', 'login_ok')) as active_days,
       (select count(*) from items i where i.owner = p.name and not i.removed) as items_on_list,
       (select count(*) from claims c where c.person = p.name) as gifts_claimed,
       count(*) filter (where e.type = 'comment') as comments,
       count(*) filter (where e.type = 'tag_sent') as questions_asked
from people p left join events e on e.person = p.name
group by p.name, p.label, p.last_seen
order by active_days desc, p.last_seen desc nulls last;

-- 6) FEATURE USE: what people actually do (counts only; the app never logs comment text or item names)
select type, count(*) as times, count(distinct person) as people
from events
where type in ('claim','unclaim','comment','react','item_add','item_edit','item_remove','reorder','set_mode',
               'status','spent','budget','tag_sent','ask_owner','ask_answered','inbox_open',
               'family_created','family_joined','family_left')
group by type order by times desc;

-- 7) GIFT PROGRESS: how many items are claimed, and how far along the claims are
select (select count(*) from items where not removed) as items_on_lists,
       (select count(distinct item_id) from claims c join items i on i.id = c.item_id and not i.removed) as items_claimed,
       (select count(*) from claims where status = 'planned') as planned,
       (select count(*) from claims where status = 'bought') as bought,
       (select count(*) from claims where status = 'wrapped') as wrapped,
       (select count(*) from claims where status = 'given') as given;

-- 8) UNCLAIMED ITEMS BY LIST: who still needs gifts bought
select coalesce(p.label, i.owner) as list_owner, i.owner as handle, count(*) as items,
       count(*) filter (where not exists (select 1 from claims c where c.item_id = i.id)) as unclaimed
from items i left join people p on p.name = i.owner
where not i.removed group by 1, 2 having count(*) filter (where not exists (select 1 from claims c where c.item_id = i.id)) > 0
order by unclaimed desc;

-- 9) GROUPS: size, admins, last activity
select f.name as "group", count(m.person) as members,
       count(*) filter (where m.role = 'admin') as admins,
       (select max(e.at) at time zone 'America/New_York' from events e where e.details->>'fam' = f.id::text) as last_group_event
from families f left join memberships m on m.family_id = f.id
group by f.id, f.name order by members desc;

-- 10) QUESTIONS TO LIST OWNERS: asked vs answered vs waiting
select count(*) filter (where kind = 'ask') as asked,
       count(*) filter (where kind = 'ask' and answered_at is not null) as answered,
       count(*) filter (where kind = 'ask' and answered_at is null) as waiting
from notifications;

-- 11) ONE PERSON'S RECENT ACTIVITY. Replace Kat with their HANDLE (see query 3 or 5; a second Kat is usually Kat~2)
select at at time zone 'America/New_York' as time, type, details
from events where person = 'Kat' order by at desc limit 100;

-- 12) SIGN-UP FUNNEL: how far people get (the same steps as the Insights page)
select (select count(*) from people) as added_to_a_group,
       (select count(*) from people where pin_hash is not null) as picked_a_pin,
       (select count(distinct owner) from items) as added_a_gift_to_their_list,
       (select count(distinct person) from claims) as claimed_a_gift,
       (select count(distinct author) from comments) as wrote_a_comment;

-- 13) WHO REGISTERED, AND HOW FAR EACH PERSON GOT (newest first)
select coalesce(p.label, p.name) as name, p.name as handle,
       (select string_agg(f.name, ', ' order by f.name) from memberships m join families f on f.id = m.family_id where m.person = p.name) as groups,
       p.created_at at time zone 'America/New_York' as added,
       p.pin_hash is not null as picked_pin,
       (select count(*) from items i where i.owner = p.name and not i.removed) as items_on_list,
       (select count(*) from claims c where c.person = p.name) as gifts_claimed
from people p order by p.created_at desc;
