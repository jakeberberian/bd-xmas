-- Unique link ids for every person, plus the opt-in public view-only link.
-- Run once in Supabase > SQL Editor.
alter table people add column if not exists share_id text;
alter table people add column if not exists public_on boolean not null default false;
update people set share_id = substr(replace(gen_random_uuid()::text, '-', ''), 1, 10) where share_id is null;
create unique index if not exists people_share_id_key on people(share_id);
